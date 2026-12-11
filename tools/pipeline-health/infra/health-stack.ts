import { fileURLToPath } from "node:url";

import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps, Tags } from "aws-cdk-lib";
import * as apigw from "aws-cdk-lib/aws-apigatewayv2";
import { HttpJwtAuthorizer } from "aws-cdk-lib/aws-apigatewayv2-authorizers";
import { HttpLambdaIntegration } from "aws-cdk-lib/aws-apigatewayv2-integrations";
import * as budgets from "aws-cdk-lib/aws-budgets";
import * as cloudwatch from "aws-cdk-lib/aws-cloudwatch";
import { SnsAction } from "aws-cdk-lib/aws-cloudwatch-actions";
import * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as iam from "aws-cdk-lib/aws-iam";
import * as lambda from "aws-cdk-lib/aws-lambda";
import { NodejsFunction } from "aws-cdk-lib/aws-lambda-nodejs";
import * as logs from "aws-cdk-lib/aws-logs";
import * as scheduler from "aws-cdk-lib/aws-scheduler";
import { LambdaInvoke } from "aws-cdk-lib/aws-scheduler-targets";
import * as sns from "aws-cdk-lib/aws-sns";
import type { Construct } from "constructs";

import { DEPLOY_PROJECT } from "./deploy-stack.ts";

export const PAGE_ORIGIN = "https://health.graphty.app";
export const CI_ISSUER = "https://token.actions.githubusercontent.com";
export const CI_AUDIENCE = "graphty-health";
/** The results service's audience (tools/results/client.mjs), so CI's RESULTS_URL can name this API (#3607). */
export const RESULTS_AUDIENCE = "graphty-results";
/** The results service's reads this API answers as the Worker does (src/handlers/results.ts). */
export const RESULTS_READS = [
    "/v1/plan",
    "/v1/site",
    "/v1/quarantine",
    "/v1/candidate",
    "/v1/release-state",
    "/v1/failures",
    "/v1/durations/medians",
    "/v1/durations/tests/{name}",
    "/v1/story-captures",
    "/v1/story-reach",
];
/**
 * Per-route request limits. A few viewers (60 s cache) and the MCP server read; one route at 5 a second is still
 * 430,000 requests a day, so the daily read budget (DAILY_READ_LIMIT) caps what they cost in DynamoDB. CI's posts
 * arrive in bursts when shards finish; 20 a second matches the Ingest Lambda's 20 reserved instances.
 */
export const READ_THROTTLE = { rate: 5, burst: 20 };
export const WRITE_THROTTLE = { rate: 20, burst: 100 };
export const MONTHLY_BUDGET_USD = 50;
/** The release scheduler's switch: "dry-run" logs the dispatch it would make, "live" makes it (#3608). */
export const RELEASE_DISPATCH_MODE: "dry-run" | "live" = "dry-run";
/** The release slots, in EventBridge Scheduler cron syntax (UTC): the Worker's four crons. */
export const RELEASE_SLOTS = "cron(0 0,6,12,18 * * ? *)";
/** The daily deploy key check (UTC): the Worker's KEY_CHECK_CRON. */
export const DEPLOY_KEY_CHECK = "cron(17 3 * * ? *)";
/**
 * The tag on every resource of the stack. The Budget cannot filter on it: this project's account is
 * a linked account, and Billing refuses to activate cost-allocation tags there ("Linked account
 * doesn't have access to cost allocation tags"), so a tag filter would match no cost and the Budget
 * would never fire. The Budget therefore counts the whole account; a service that moves into this
 * account must get its own project, or this Budget's limit and deny action must be revisited.
 */
export const COST_TAG = { key: "graphty-cost", value: "graphty-health" };
/**
 * This machine's writes, checked by the ingest Lambda's own local token comparison: the dashboard's local rows, and
 * the results service's local test records (#3607), which the JWT authorizer on CI's paths would refuse.
 */
const LOCAL_WRITES = ["/v1/local/{kind}", "/v1/local/results/{kind}"];
export const CI_ROUTES = [
    "/v1/invocations",
    "/v1/failures",
    "/v1/durations",
    "/v1/verdicts",
    "/v1/sites",
    "/v1/benchmarks",
    "/v1/issues",
    "/v1/channel-moves",
    "/v1/hold",
    "/v1/base-checks",
    "/v1/story-captures",
    "/v1/story-reach",
];
/** The results service's writes that are not a POST (src/handlers/ingest.ts). */
export const CI_OTHER_WRITES: [apigw.HttpMethod, string][] = [
    [apigw.HttpMethod.DELETE, "/v1/base-checks"],
    [apigw.HttpMethod.PUT, "/v1/durations/tests/{name}"],
];
export interface HealthStackProps extends StackProps {
    /**
     * An extra CORS origin (cdk context `devOrigin`), for `vite preview` of the page, which has no proxy. The dev
     * server proxies the API and needs none.
     */
    devOrigin?: string;
}

const root = fileURLToPath(new URL("..", import.meta.url));

/** The pipeline health backend (design/ci/health-dashboard.md, sections 10 and 13). */
export class HealthStack extends Stack {
    /**
     * Defines the whole backend.
     * @param scope - the CDK app
     * @param id - the stack name
     * @param props - stack properties and the optional dev origin
     */
    constructor(scope: Construct, id: string, props: HealthStackProps = {}) {
        super(scope, id, props);
        Tags.of(this).add(COST_TAG.key, COST_TAG.value);

        const table = new dynamodb.TableV2(this, "Table", {
            tableName: "graphty-health",
            partitionKey: { name: "pk", type: dynamodb.AttributeType.STRING },
            sortKey: { name: "sk", type: dynamodb.AttributeType.STRING },
            billing: dynamodb.Billing.onDemand(),
            timeToLiveAttribute: "ttl",
            deletionProtection: true,
            removalPolicy: RemovalPolicy.RETAIN,
        });

        const fn = (
            name: string,
            reserved: number,
            timeout: number,
            memorySize = 256,
            entry = name.toLowerCase(),
            functionName?: string,
        ): NodejsFunction => {
            const logGroup = new logs.LogGroup(this, `${name}Logs`, {
                retention: logs.RetentionDays.TWO_WEEKS,
                removalPolicy: RemovalPolicy.DESTROY,
            });
            const f = new NodejsFunction(this, name, {
                entry: `${root}src/handlers/${entry}.ts`,
                functionName,
                projectRoot: root,
                depsLockFilePath: `${root}pnpm-lock.yaml`,
                runtime: lambda.Runtime.NODEJS_22_X,
                architecture: lambda.Architecture.ARM_64,
                memorySize,
                timeout: Duration.seconds(timeout),
                reservedConcurrentExecutions: reserved,
                logGroup,
                environment: { TABLE_NAME: table.tableName },
                bundling: { minify: true },
            });
            return f;
        };
        // Each function reads only the SSM parameters its code names (#7274); Read and Results read none. The names match
        // src (pinned by test/stack.test.ts): infra cannot import src, whose .js specifiers plain node cannot load.
        const readParams = (f: NodejsFunction, actions: string[], names: string[]): void => {
            f.addToRolePolicy(
                new iam.PolicyStatement({
                    actions,
                    resources: names.map((n) =>
                        this.formatArn({ service: "ssm", resource: "parameter", resourceName: `graphty-health/${n}` }),
                    ),
                }),
            );
            f.addToRolePolicy(
                new iam.PolicyStatement({
                    actions: ["kms:Decrypt"],
                    resources: ["*"],
                    conditions: { StringEquals: { "kms:ViaService": `ssm.${this.region}.amazonaws.com` } },
                }),
            );
        };
        const appParams = (app: string): string[] =>
            ["app-id", "installation-id", "private-key"].map((k) => `${app}/${k}`);
        // 1024 MB for the CPU share (at 256 MB a 200-row local post took 4-10 s); 28 s stays under the HTTP API 30 s.
        const ingest = fn("Ingest", 20, 28, 1024);
        const read = fn("Read", 5, 10);
        // A plan reads up to 100 variants' newest 1,000 runs at once: the CPU share of 1024 MB, and the ingest's 28 s.
        const results = fn("Results", 5, 28, 1024);
        readParams(ingest, ["ssm:GetParameter"], ["local-token-sha256"]);
        // The collector also recomputes rollups, runs the SLA engine and writes about 40 gzipped page items.
        const collector = fn("Collector", 1, 240, 512);
        // A cycle that timed out is not run again: Lambda's two default retries of the scheduled invocation each read
        // another 240 s of raw items, and the next cycle is 5 minutes away anyway (#11436).
        collector.configureAsyncInvoke({ retryAttempts: 0 });
        readParams(
            collector,
            ["ssm:GetParameter", "ssm:GetParameters"],
            [
                ...appParams("github-app"),
                ...appParams("release-scheduler"),
                "results/url",
                "results/token",
                "pushover/app-token",
                "pushover/user-key",
                "cloudflare/token",
                "cloudflare/account-id",
            ],
        );
        // The collector's AWS money line (design section 7): Cost Explorer, read once a day.
        collector.addToRolePolicy(new iam.PolicyStatement({ actions: ["ce:GetCostAndUsage"], resources: ["*"] }));
        // Measured usage (src/collector/usage.ts): the table's consumed capacity, Lambda invocations and the API's
        // requests by day, read hourly. GetMetricData takes no resource.
        collector.addToRolePolicy(new iam.PolicyStatement({ actions: ["cloudwatch:GetMetricData"], resources: ["*"] }));
        // The collector starts the deploy build (deploy-stack.ts) when master's tools/pipeline-health changes. The
        // project lives in the other stack: an ARN string, no cross-stack reference.
        collector.addEnvironment("DEPLOY_PROJECT", DEPLOY_PROJECT);
        collector.addToRolePolicy(
            new iam.PolicyStatement({
                actions: ["codebuild:StartBuild", "codebuild:BatchGetBuilds"],
                resources: [
                    this.formatArn({ service: "codebuild", resource: "project", resourceName: DEPLOY_PROJECT }),
                ],
            }),
        );
        table.grantReadWriteData(ingest);
        table.grantReadData(read);
        table.grantReadData(results);
        // The public reads' daily budget (readMeter in src/model/raw.ts): each read Lambda adds to the day's QUOTA item.
        for (const f of [read, results]) {
            f.addToRolePolicy(
                new iam.PolicyStatement({
                    actions: ["dynamodb:UpdateItem"],
                    resources: [table.tableArn],
                    conditions: { "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["QUOTA#*"] } },
                }),
            );
        }
        table.grantReadWriteData(collector);
        // The four-week backfill (section 10.4): the collector's code invoked by hand with {"mode":"backfill"}, in
        // 15-minute slices that resume from a cursor, so it never holds up the scheduled cycle's one slot.
        const backfill = fn("Backfill", 1, 900, 512, "collector", "graphty-health-backfill");
        table.grantReadWriteData(backfill);
        readParams(backfill, ["ssm:GetParameters"], appParams("github-app"));

        // HTTP API: public reads, CI writes behind the GitHub OIDC JWT authorizer, local writes
        // checked by the ingest Lambda's own token comparison.
        const api = new apigw.HttpApi(this, "Api", {
            apiName: "graphty-health",
            corsPreflight: {
                allowOrigins: [PAGE_ORIGIN, ...(props.devOrigin ? [props.devOrigin] : [])],
                allowMethods: [apigw.CorsHttpMethod.GET],
                maxAge: Duration.hours(1),
            },
        });
        collector.addEnvironment("API_ID", api.apiId);
        const readTarget = new HttpLambdaIntegration("ReadTarget", read);
        const ingestTarget = new HttpLambdaIntegration("IngestTarget", ingest);
        const resultsTarget = new HttpLambdaIntegration("ResultsTarget", results);
        const jwt = new HttpJwtAuthorizer("GitHubOidc", CI_ISSUER, { jwtAudience: [CI_AUDIENCE, RESULTS_AUDIENCE] });
        const readPaths = ["/v1/health", "/v1/status", "/v1/page/{page}", "/v1/{proxy+}"];
        const routes = [
            ...readPaths.flatMap((path) =>
                api.addRoutes({ path, methods: [apigw.HttpMethod.GET], integration: readTarget }),
            ),
            ...RESULTS_READS.flatMap((path) =>
                api.addRoutes({ path, methods: [apigw.HttpMethod.GET], integration: resultsTarget }),
            ),
            // CI posts the results service's own paths, so one client sends the same bodies to both.
            ...CI_ROUTES.flatMap((path) =>
                api.addRoutes({ path, methods: [apigw.HttpMethod.POST], integration: ingestTarget, authorizer: jwt }),
            ),
            ...CI_OTHER_WRITES.flatMap(([method, path]) =>
                api.addRoutes({ path, methods: [method], integration: ingestTarget, authorizer: jwt }),
            ),
            ...LOCAL_WRITES.flatMap((path) =>
                api.addRoutes({ path, methods: [apigw.HttpMethod.POST], integration: ingestTarget }),
            ),
        ];
        const stage = (api.defaultStage as apigw.HttpStage).node.defaultChild as apigw.CfnStage;
        const throttle = (t: { rate: number; burst: number }): apigw.CfnStage.RouteSettingsProperty => ({
            throttlingRateLimit: t.rate,
            throttlingBurstLimit: t.burst,
        });
        stage.defaultRouteSettings = throttle(READ_THROTTLE);
        // routeSettings is untyped JSON, so CloudFormation's own (PascalCase) keys go in as is.
        const write = { ThrottlingRateLimit: WRITE_THROTTLE.rate, ThrottlingBurstLimit: WRITE_THROTTLE.burst };
        stage.routeSettings = Object.fromEntries(
            [
                ...[...CI_ROUTES, ...LOCAL_WRITES].map((path) => `POST ${path}`),
                ...CI_OTHER_WRITES.map(([method, path]) => `${method} ${path}`),
            ].map((key) => [key, write]),
        );
        for (const route of routes) {
            stage.node.addDependency(route);
        }

        // The release scheduler (#3608), in dry run beside the Cloudflare Worker (tools/release-scheduler/): it logs the
        // release.yml dispatch it would make and dispatches nothing until RELEASE_DISPATCH is "live".
        const releaseScheduler = fn("ReleaseScheduler", 1, 30, 256, "release-scheduler");
        releaseScheduler.addEnvironment("RELEASE_DISPATCH", RELEASE_DISPATCH_MODE);
        readParams(releaseScheduler, ["ssm:GetParameters"], appParams("release-scheduler"));
        new scheduler.Schedule(this, "ReleaseSchedule", {
            schedule: scheduler.ScheduleExpression.expression(RELEASE_SLOTS),
            target: new LambdaInvoke(releaseScheduler, {
                retryAttempts: 0,
                input: scheduler.ScheduleTargetInput.fromObject({ slot: scheduler.ContextAttribute.scheduledTime }),
            }),
            description: "Start release.yml at 00:00, 06:00, 12:00 and 18:00 UTC (dry run until RELEASE_DISPATCH=live)",
        });
        new scheduler.Schedule(this, "DeployKeyCheckSchedule", {
            schedule: scheduler.ScheduleExpression.expression(DEPLOY_KEY_CHECK),
            target: new LambdaInvoke(releaseScheduler, {
                retryAttempts: 0,
                input: scheduler.ScheduleTargetInput.fromObject({ check: "deploy-keys" }),
            }),
            description:
                "Check that the release key is graphty-monorepo's only write deploy key (files nothing in dry run)",
        });

        new scheduler.Schedule(this, "CollectorSchedule", {
            schedule: scheduler.ScheduleExpression.rate(Duration.minutes(5)),
            target: new LambdaInvoke(collector, { retryAttempts: 0 }),
            description: "Run the pipeline health collector",
        });

        // Alarms reach the owner through SNS email, subscribed outside the code
        // (tmp/health-alarm-email.sh), so no address sits in the repository.
        const topic = new sns.Topic(this, "Alarms", { topicName: "graphty-health-alarms" });
        for (const service of ["budgets.amazonaws.com", "cloudwatch.amazonaws.com"]) {
            topic.addToResourcePolicy(
                new iam.PolicyStatement({
                    actions: ["sns:Publish"],
                    principals: [new iam.ServicePrincipal(service)],
                    resources: [topic.topicArn],
                    conditions: { StringEquals: { "aws:SourceAccount": this.account } },
                }),
            );
        }

        // Dead-man switch: no successful collector run in 20 minutes (section 13).
        const period = Duration.minutes(5);
        const deadMan = new cloudwatch.Alarm(this, "CollectorDeadMan", {
            alarmName: "graphty-health-collector-dead-man",
            alarmDescription: "No successful pipeline health collector run in 20 minutes",
            metric: new cloudwatch.MathExpression({
                expression: "inv - FILL(err, 0)",
                label: "successful runs",
                period,
                usingMetrics: {
                    inv: collector.metricInvocations({ period, statistic: "Sum" }),
                    err: collector.metricErrors({ period, statistic: "Sum" }),
                },
            }),
            threshold: 1,
            comparisonOperator: cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD,
            evaluationPeriods: 4,
            datapointsToAlarm: 4,
            treatMissingData: cloudwatch.TreatMissingData.BREACHING,
        });
        deadMan.addAlarmAction(new SnsAction(topic));
        deadMan.addOkAction(new SnsAction(topic));

        // The alert path itself (section 13): sendAlerts never throws, so a revoked Pushover key or a table error
        // shows only in the run's logged result ({"alerts": {state, failed}}). Three runs in a row of that emails.
        const alertsFailing = new logs.MetricFilter(this, "AlertsFailingFilter", {
            logGroup: collector.logGroup,
            filterPattern: logs.FilterPattern.literal(
                '{ ($.alerts.state = "error") || ($.alerts.state = "not set up") || ($.alerts.failed > 0) }',
            ),
            metricNamespace: "graphty-health",
            metricName: "AlertsFailing",
            metricValue: "1",
        });
        const alertsAlarm = new cloudwatch.Alarm(this, "AlertsFailing", {
            alarmName: "graphty-health-alerts-failing",
            alarmDescription: "The pipeline health alerts could not reach Pushover for three collector runs in a row",
            metric: alertsFailing.metric({ period, statistic: "Sum" }),
            threshold: 1,
            comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
            evaluationPeriods: 3,
            datapointsToAlarm: 3,
            treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
        });
        alertsAlarm.addAlarmAction(new SnsAction(topic));
        alertsAlarm.addOkAction(new SnsAction(topic));

        // The release clock's own dead-man switch (#3608): each slot logs one `releaseScheduler` line, dry run or live.
        // Two empty 6-hour periods in a row means a slot was missed (the newest period may still be filling), as when
        // the stack's schedules stopped for six days in November 2026 with nothing noticing.
        const slotsLogged = new logs.MetricFilter(this, "ReleaseSlotsFilter", {
            logGroup: releaseScheduler.logGroup,
            filterPattern: logs.FilterPattern.exists("$.releaseScheduler"),
            metricNamespace: "graphty-health",
            metricName: "ReleaseSlots",
            metricValue: "1",
        });
        const slotsAlarm = new cloudwatch.Alarm(this, "ReleaseSlotsMissed", {
            alarmName: "graphty-health-release-slot-missed",
            alarmDescription: "The release scheduler logged no slot for two 6-hour periods in a row",
            metric: slotsLogged.metric({ period: Duration.hours(6), statistic: "Sum" }),
            threshold: 1,
            comparisonOperator: cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD,
            evaluationPeriods: 2,
            datapointsToAlarm: 2,
            treatMissingData: cloudwatch.TreatMissingData.BREACHING,
        });
        slotsAlarm.addAlarmAction(new SnsAction(topic));
        slotsAlarm.addOkAction(new SnsAction(topic));

        // Spend protection, layer 2 (section 10.5): a monthly Budget that emails and, at 100%
        // actual, attaches a deny-all policy to the Lambda roles.
        const budgetName = "graphty-health";
        const notify = (
            notificationType: string,
            threshold: number,
        ): budgets.CfnBudget.NotificationWithSubscribersProperty => ({
            notification: {
                notificationType,
                comparisonOperator: "GREATER_THAN",
                threshold,
                thresholdType: "PERCENTAGE",
            },
            subscribers: [{ subscriptionType: "SNS", address: topic.topicArn }],
        });
        const budget = new budgets.CfnBudget(this, "Budget", {
            budget: {
                budgetName,
                budgetType: "COST",
                timeUnit: "MONTHLY",
                budgetLimit: { amount: MONTHLY_BUDGET_USD, unit: "USD" },
                // Credits would hide the spend until they run out, so count cost before credits.
                // No tag filter: see COST_TAG.
                costTypes: { includeCredit: false, includeRefund: false },
            },
            notificationsWithSubscribers: [notify("ACTUAL", 50), notify("FORECASTED", 100)],
        });
        budget.node.addDependency(topic);

        const denyAll = new iam.ManagedPolicy(this, "DenyAll", {
            description: "Attached by the graphty-health Budget action at 100% of the monthly budget",
            statements: [new iam.PolicyStatement({ effect: iam.Effect.DENY, actions: ["*"], resources: ["*"] })],
        });
        const roles = [ingest, read, results, collector, backfill, releaseScheduler].map((f) => f.role as iam.IRole);
        const actionRole = new iam.Role(this, "BudgetActionRole", {
            assumedBy: new iam.ServicePrincipal("budgets.amazonaws.com", {
                conditions: { StringEquals: { "aws:SourceAccount": this.account } },
            }),
        });
        actionRole.addToPolicy(
            new iam.PolicyStatement({
                actions: ["iam:AttachRolePolicy", "iam:DetachRolePolicy"],
                resources: roles.map((r) => r.roleArn),
                conditions: { ArnEquals: { "iam:PolicyARN": denyAll.managedPolicyArn } },
            }),
        );
        const action = new budgets.CfnBudgetsAction(this, "BudgetDenyAction", {
            budgetName,
            notificationType: "ACTUAL",
            actionType: "APPLY_IAM_POLICY",
            actionThreshold: { type: "PERCENTAGE", value: 100 },
            approvalModel: "AUTOMATIC",
            executionRoleArn: actionRole.roleArn,
            definition: {
                iamActionDefinition: { policyArn: denyAll.managedPolicyArn, roles: roles.map((r) => r.roleName) },
            },
            subscribers: [{ type: "SNS", address: topic.topicArn }],
        });
        action.node.addDependency(budget);

        new CfnOutput(this, "ApiUrl", { value: api.apiEndpoint });
        new CfnOutput(this, "TableName", { value: table.tableName });
        new CfnOutput(this, "TopicArn", { value: topic.topicArn });
    }
}
