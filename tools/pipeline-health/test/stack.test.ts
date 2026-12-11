import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { beforeAll, describe, expect, it } from "vitest";

import { HealthStack } from "../infra/health-stack.ts";
import { SECRETS } from "../src/alerts/index.js";
import { APP_PARAMS, DISPATCH_APP_PARAMS } from "../src/collector/github.js";
import { SLICE_STORE_PARAMS } from "../src/collector/slices.js";
import { CLOUDFLARE_PARAMS } from "../src/collector/usage.js";
import { LOCAL_TOKEN_PARAMETER } from "../src/handlers/ingest.js";

let t: Template;
beforeAll(() => {
    const app = new App();
    const stack = new HealthStack(app, "test", {
        env: { account: "494945606241", region: "us-east-2" },
        devOrigin: "https://dev.example:9123",
    });
    t = Template.fromStack(stack);
});

describe("health stack", () => {
    it("keeps the table on demand, retained, protected, with TTL", () => {
        t.hasResource("AWS::DynamoDB::GlobalTable", {
            DeletionPolicy: "Retain",
            Properties: Match.objectLike({
                TableName: "graphty-health",
                BillingMode: "PAY_PER_REQUEST",
                TimeToLiveSpecification: { AttributeName: "ttl", Enabled: true },
                Replicas: [Match.objectLike({ DeletionProtectionEnabled: true })],
            }),
        });
    });

    it("reserves concurrency 20 / 5 / 5 / 1 / 1 / 1 on arm64 Node 22 with the right timeouts", () => {
        const fns = Object.values(t.findResources("AWS::Lambda::Function")).map((r) => r.Properties);
        const shapes = fns
            .map((p) => [p.ReservedConcurrentExecutions, p.Timeout, p.Runtime, p.Architectures[0]])
            .sort((a, b) => b[0] - a[0]);
        expect(shapes).toEqual([
            [20, 28, "nodejs22.x", "arm64"],
            [5, 10, "nodejs22.x", "arm64"],
            [5, 28, "nodejs22.x", "arm64"],
            [1, 240, "nodejs22.x", "arm64"],
            [1, 900, "nodejs22.x", "arm64"],
            [1, 30, "nodejs22.x", "arm64"],
        ]);
    });

    it("never retries a scheduled collector cycle that failed or timed out", () => {
        t.hasResourceProperties("AWS::Lambda::EventInvokeConfig", {
            FunctionName: Match.objectLike({ Ref: Match.stringLikeRegexp("^Collector") }),
            MaximumRetryAttempts: 0,
        });
    });

    it("keeps logs 14 days", () => {
        const groups = Object.values(t.findResources("AWS::Logs::LogGroup"));
        expect(groups.map((g) => g.Properties.RetentionInDays)).toEqual([14, 14, 14, 14, 14, 14]);
    });

    it("checks CI writes with the GitHub OIDC issuer and audience", () => {
        t.hasResourceProperties("AWS::ApiGatewayV2::Authorizer", {
            AuthorizerType: "JWT",
            JwtConfiguration: {
                Issuer: "https://token.actions.githubusercontent.com",
                Audience: ["graphty-health", "graphty-results"],
            },
        });
        const writes = ["invocations", "failures", "durations", "verdicts", "issues", "channel-moves", "hold"];
        for (const key of [
            ...[...writes, "base-checks", "story-captures", "story-reach"].map((path) => `POST /v1/${path}`),
            "DELETE /v1/base-checks",
            "PUT /v1/durations/tests/{name}",
        ]) {
            t.hasResourceProperties("AWS::ApiGatewayV2::Route", { RouteKey: key, AuthorizationType: "JWT" });
        }
        for (const key of ["POST /v1/local/{kind}", "POST /v1/local/results/{kind}"]) {
            t.hasResourceProperties("AWS::ApiGatewayV2::Route", { RouteKey: key, AuthorizationType: "NONE" });
        }
        const reads = ["GET /v1/health", "GET /v1/status", "GET /v1/page/{page}", "GET /v1/{proxy+}"];
        const results = ["plan", "site", "quarantine", "candidate", "release-state", "failures", "story-reach"];
        for (const key of [
            ...reads,
            ...results.map((path) => `GET /v1/${path}`),
            "GET /v1/durations/medians",
            "GET /v1/durations/tests/{name}",
            "GET /v1/story-captures",
        ]) {
            t.hasResourceProperties("AWS::ApiGatewayV2::Route", { RouteKey: key, AuthorizationType: "NONE" });
        }
    });

    it("throttles reads 5/20 and writes 20/100", () => {
        t.hasResourceProperties("AWS::ApiGatewayV2::Stage", {
            DefaultRouteSettings: { ThrottlingRateLimit: 5, ThrottlingBurstLimit: 20 },
            RouteSettings: {
                "POST /v1/invocations": { ThrottlingRateLimit: 20, ThrottlingBurstLimit: 100 },
                "POST /v1/verdicts": { ThrottlingRateLimit: 20, ThrottlingBurstLimit: 100 },
                "POST /v1/local/{kind}": { ThrottlingRateLimit: 20, ThrottlingBurstLimit: 100 },
                "POST /v1/local/results/{kind}": { ThrottlingRateLimit: 20, ThrottlingBurstLimit: 100 },
                "PUT /v1/durations/tests/{name}": { ThrottlingRateLimit: 20, ThrottlingBurstLimit: 100 },
            },
        });
    });

    it("allows GET from the page and the devOrigin context origin only", () => {
        t.hasResourceProperties("AWS::ApiGatewayV2::Api", {
            CorsConfiguration: Match.objectLike({
                AllowOrigins: ["https://health.graphty.app", "https://dev.example:9123"],
                AllowMethods: ["GET"],
            }),
        });
    });

    it("runs the collector every 5 minutes", () => {
        t.hasResourceProperties("AWS::Scheduler::Schedule", { ScheduleExpression: "rate(5 minutes)" });
    });

    it("fires the release scheduler at the Worker's four UTC slots, in dry run, with the slot time (#3608)", () => {
        t.hasResourceProperties("AWS::Scheduler::Schedule", {
            ScheduleExpression: "cron(0 0,6,12,18 * * ? *)",
            Target: Match.objectLike({ Input: JSON.stringify({ slot: "<aws.scheduler.scheduled-time>" }) }),
        });
        t.hasResourceProperties("AWS::Lambda::Function", {
            Timeout: 30,
            Environment: { Variables: Match.objectLike({ RELEASE_DISPATCH: "dry-run" }) },
        });
    });

    it("runs the Worker's daily deploy key check at 03:17 UTC through the release scheduler (#3608)", () => {
        t.hasResourceProperties("AWS::Scheduler::Schedule", {
            ScheduleExpression: "cron(17 3 * * ? *)",
            Target: Match.objectLike({
                Arn: Match.objectLike({ "Fn::GetAtt": [Match.stringLikeRegexp("^ReleaseScheduler"), "Arn"] }),
                Input: JSON.stringify({ check: "deploy-keys" }),
                RetryPolicy: Match.objectLike({ MaximumRetryAttempts: 0 }),
            }),
        });
    });

    it("alarms when the release scheduler logged no slot for two 6-hour periods (#3608)", () => {
        t.hasResourceProperties("AWS::Logs::MetricFilter", {
            FilterPattern: '{ $.releaseScheduler = "*" }',
            LogGroupName: Match.objectLike({ Ref: Match.stringLikeRegexp("^ReleaseSchedulerLogs") }),
            MetricTransformations: [Match.objectLike({ MetricName: "ReleaseSlots", MetricValue: "1" })],
        });
        const found = t.findResources("AWS::CloudWatch::Alarm", {
            Properties: { AlarmName: "graphty-health-release-slot-missed" },
        });
        const alarm = Object.values(found)[0].Properties;
        expect(alarm.MetricName).toBe("ReleaseSlots");
        expect(alarm.Period).toBe(21600);
        expect(alarm.EvaluationPeriods).toBe(2);
        expect(alarm.DatapointsToAlarm).toBe(2);
        expect(alarm.TreatMissingData).toBe("breaching");
        expect(alarm.ComparisonOperator).toBe("LessThanThreshold");
        expect(alarm.AlarmActions).toHaveLength(1);
        expect(alarm.OKActions).toHaveLength(1);
    });

    it("alarms when no collector run succeeded in 20 minutes, on ALARM and OK", () => {
        const found = t.findResources("AWS::CloudWatch::Alarm", {
            Properties: { AlarmName: "graphty-health-collector-dead-man" },
        });
        const alarm = Object.values(found)[0].Properties;
        expect(alarm.EvaluationPeriods).toBe(4);
        expect(alarm.DatapointsToAlarm).toBe(4);
        expect(alarm.TreatMissingData).toBe("breaching");
        expect(alarm.ComparisonOperator).toBe("LessThanThreshold");
        expect(alarm.Metrics[0].Expression).toBe("inv - FILL(err, 0)");
        expect(alarm.Metrics.find((m: { Id: string }) => m.Id === "inv").MetricStat.Period).toBe(300);
        expect(alarm.AlarmActions).toHaveLength(1);
        expect(alarm.OKActions).toHaveLength(1);
    });

    it("alarms when the alerts could not reach Pushover for three runs in a row", () => {
        t.hasResourceProperties("AWS::Logs::MetricFilter", {
            FilterPattern: '{ ($.alerts.state = "error") || ($.alerts.state = "not set up") || ($.alerts.failed > 0) }',
        });
        t.hasResourceProperties("AWS::CloudWatch::Alarm", {
            AlarmName: "graphty-health-alerts-failing",
            EvaluationPeriods: 3,
            DatapointsToAlarm: 3,
            ComparisonOperator: "GreaterThanOrEqualToThreshold",
            TreatMissingData: "notBreaching",
        });
    });

    it("budgets 50 USD and denies the Lambda roles at 100% actual", () => {
        t.hasResourceProperties("AWS::Budgets::Budget", {
            Budget: Match.objectLike({
                BudgetLimit: { Amount: 50, Unit: "USD" },
                TimeUnit: "MONTHLY",
                CostTypes: Match.objectLike({ IncludeCredit: false }),
            }),
        });
        t.hasResourceProperties("AWS::DynamoDB::GlobalTable", {
            Replicas: [Match.objectLike({ Tags: Match.arrayWith([{ Key: "graphty-cost", Value: "graphty-health" }]) })],
        });
        const action = Object.values(t.findResources("AWS::Budgets::BudgetsAction"))[0].Properties;
        expect(action.ActionType).toBe("APPLY_IAM_POLICY");
        expect(action.ActionThreshold).toEqual({ Type: "PERCENTAGE", Value: 100 });
        expect(action.Definition.IamActionDefinition.Roles).toHaveLength(6);
        t.hasResourceProperties("AWS::IAM::ManagedPolicy", {
            PolicyDocument: { Statement: [{ Effect: "Deny", Action: "*", Resource: "*" }], Version: "2012-10-17" },
        });
    });

    it("lets Budgets and CloudWatch publish to the alarm topic", () => {
        const policy = Object.values(t.findResources("AWS::SNS::TopicPolicy"))[0].Properties;
        const services = policy.PolicyDocument.Statement.map(
            (s: { Principal: { Service: string } }) => s.Principal.Service,
        );
        expect(services).toEqual(expect.arrayContaining(["budgets.amazonaws.com", "cloudwatch.amazonaws.com"]));
    });

    it("lets the public reads add to the day's QUOTA item only, and the collector read CloudWatch", () => {
        const statements = Object.values(t.findResources("AWS::IAM::Policy")).flatMap(
            (p) => p.Properties.PolicyDocument.Statement as { Action: string | string[]; Condition?: unknown }[],
        );
        const quota = statements.filter((s) => s.Action === "dynamodb:UpdateItem");
        expect(quota).toHaveLength(2);
        for (const s of quota) {
            expect(s.Condition).toEqual({ "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["QUOTA#*"] } });
        }
        expect(statements.some((s) => s.Action === "cloudwatch:GetMetricData")).toBe(true);
        t.hasResourceProperties("AWS::Lambda::Function", {
            Environment: { Variables: Match.objectLike({ API_ID: Match.anyValue() }) },
        });
    });

    it("lets the collector start and read the deploy build, and names the project", () => {
        t.hasResourceProperties("AWS::Lambda::Function", {
            Environment: { Variables: Match.objectLike({ DEPLOY_PROJECT: "graphty-health-deploy" }) },
        });
        const statements = Object.values(t.findResources("AWS::IAM::Policy")).flatMap(
            (p) => p.Properties.PolicyDocument.Statement as { Action: string | string[]; Resource: unknown }[],
        );
        const build = statements.filter((s) => [s.Action].flat().includes("codebuild:StartBuild"));
        expect(build).toHaveLength(1);
        expect([build[0].Action].flat().sort()).toEqual(["codebuild:BatchGetBuilds", "codebuild:StartBuild"]);
        expect(JSON.stringify(build[0].Resource)).toMatch(
            /:codebuild:us-east-2:494945606241:project\/graphty-health-deploy"/,
        );
    });

    it("gives each function only the SSM parameters its code reads, and Read none (#7274)", () => {
        type Statement = { Action: string | string[]; Resource: unknown };
        const grants = (fn: string): Statement[] =>
            Object.values(t.findResources("AWS::IAM::Policy"))
                .filter((p) => JSON.stringify(p.Properties.Roles).includes(`"${fn}ServiceRole`))
                .flatMap((p) => p.Properties.PolicyDocument.Statement as Statement[]);
        const ssm = (fn: string): { actions: string[]; params: string[] } => {
            const statements = grants(fn).filter((s) => [s.Action].flat().some((a) => a.startsWith("ssm:")));
            return {
                actions: [...new Set(statements.flatMap((s) => [s.Action].flat()))].sort(),
                params: statements
                    .flatMap((s) => [s.Resource].flat())
                    .map((r) => /:parameter(\/[^"]+)"/.exec(JSON.stringify(r))?.[1] ?? JSON.stringify(r))
                    .sort(),
            };
        };
        const kms = (fn: string): boolean => grants(fn).some((s) => [s.Action].flat().includes("kms:Decrypt"));

        expect(ssm("Read")).toEqual({ actions: [], params: [] });
        expect(kms("Read")).toBe(false);
        expect(ssm("Ingest")).toEqual({ actions: ["ssm:GetParameter"], params: [LOCAL_TOKEN_PARAMETER] });
        expect(ssm("Collector")).toEqual({
            actions: ["ssm:GetParameter", "ssm:GetParameters"],
            params: [
                ...Object.values(APP_PARAMS),
                ...Object.values(DISPATCH_APP_PARAMS),
                ...Object.values(SLICE_STORE_PARAMS),
                ...Object.values(SECRETS),
                ...Object.values(CLOUDFLARE_PARAMS),
            ].sort(),
        });
        expect(ssm("Backfill")).toEqual({ actions: ["ssm:GetParameters"], params: Object.values(APP_PARAMS).sort() });
        expect(ssm("ReleaseScheduler")).toEqual({
            actions: ["ssm:GetParameters"],
            params: Object.values(DISPATCH_APP_PARAMS).sort(),
        });
        for (const fn of ["Ingest", "Collector", "Backfill", "ReleaseScheduler"]) {
            expect(kms(fn)).toBe(true);
        }
        const decrypt = Object.values(t.findResources("AWS::IAM::Policy"))
            .flatMap((p) => p.Properties.PolicyDocument.Statement as (Statement & { Condition?: unknown })[])
            .filter((s) => [s.Action].flat().includes("kms:Decrypt"));
        for (const s of decrypt) {
            expect(s.Condition).toEqual({ StringEquals: { "kms:ViaService": "ssm.us-east-2.amazonaws.com" } });
        }
    });
});
