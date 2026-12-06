// The collector Lambda's handler with the AWS SDK mocked: today's live state, no GitHub App in SSM.
import { generateKeyPairSync } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { APP_PARAMS } from "../../src/collector/github.ts";
import { MemoryStore } from "../../src/model/store.ts";
import { fakeGitHub, NOW } from "./fake-github.ts";

const ssmSend = vi.fn();
const docSend = vi.fn();
const ceSend = vi.fn();
let mem = new MemoryStore();
const command = (name: string) =>
    class {
        name = name;
        input: unknown;
        constructor(input: unknown) {
            this.input = input;
        }
    };
vi.mock("@aws-sdk/client-ssm", () => ({
    SSMClient: class {
        send = ssmSend;
    },
    GetParametersCommand: command("GetParameters"),
}));
vi.mock("@aws-sdk/client-cost-explorer", () => ({
    CostExplorerClient: class {
        send = ceSend;
    },
    GetCostAndUsageCommand: command("GetCostAndUsage"),
}));
const cwSend = vi.fn();
vi.mock("@aws-sdk/client-cloudwatch", () => ({
    CloudWatchClient: class {
        send = cwSend;
    },
    GetMetricDataCommand: command("GetMetricData"),
}));
vi.mock("@aws-sdk/lib-dynamodb", () => ({
    DynamoDBDocumentClient: { from: () => ({ send: docSend }) },
    GetCommand: command("Get"),
    PutCommand: command("Put"),
    QueryCommand: command("Query"),
    UpdateCommand: command("Update"),
    BatchWriteCommand: command("BatchWrite"),
}));

vi.mock("../../src/dynamo.ts", () => ({ dynamoStore: () => mem, takeReadUnits: () => 0 }));

describe("collector handler", () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    beforeEach(() => {
        vi.resetModules();
        mem = new MemoryStore();
        ssmSend
            .mockReset()
            .mockResolvedValue({ Parameters: [], InvalidParameters: ["/graphty-health/github-app/app-id"] });
        docSend.mockReset().mockResolvedValue({});
        cwSend.mockReset().mockResolvedValue({
            MetricDataResults: [{ Id: "w", Timestamps: [new Date("2026-10-25T00:00:00Z")], Values: [1200] }],
        });
        ceSend.mockReset().mockResolvedValue({
            ResultsByTime: [{ TimePeriod: { Start: "2026-10-01" }, Total: { UnblendedCost: { Amount: "0.5" } } }],
        });
        vi.stubGlobal(
            "fetch",
            vi.fn(() =>
                Promise.resolve(new Response(JSON.stringify({ created_at: "2026-10-25T23:00:00Z" }), { status: 200 })),
            ),
        );
    });

    it("writes the heartbeat, then runs the not-set-up path without calling GitHub", async () => {
        process.env.TABLE_NAME = "graphty-health";
        const { handler } = await import("../../src/handlers/collector.ts");
        const r = await handler();
        expect(r.github).toBe("not set up");
        expect(r.errors).toEqual({});
        expect(docSend.mock.calls[0][0].input).toEqual({
            TableName: "graphty-health",
            Item: { pk: "META", sk: "collector", lastRun: r.lastRun },
        });
        const urls = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]));
        expect(urls.every((u) => !u.includes("api.github.com"))).toBe(true);
        expect(ssmSend.mock.calls[0][0].input).toMatchObject({ WithDecryption: true });
        // Coverage and billing are collected without the App; the GitHub sources are left unwritten.
        expect(mem.items.has("META#source#coverage\u0000-")).toBe(true);
        expect(mem.items.has("META#source#collector\u0000-")).toBe(false);
        // CloudWatch's usage is read without any parameter; Cloudflare's waits for its token.
        expect(cwSend).toHaveBeenCalledTimes(1);
        expect(mem.items.has("META#source#cloudflare-token\u0000-")).toBe(false);
        // Then the rollups and page items are recomputed.
        expect([...mem.items.keys()].some((k) => k.startsWith("PAGE#status"))).toBe(true);
    });

    it("stops GitHub collection when its share of the run is spent, and still writes the views in time (#11335)", async () => {
        // 2026-12-04: GitHub answered 502 after 10 s to job pages of stuck queued runs; collection took the whole
        // 240 s and the Lambda was killed before it wrote the views, every run.
        const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
        const app: Record<string, string> = {
            [APP_PARAMS.appId]: "1",
            [APP_PARAMS.installationId]: "2",
            [APP_PARAMS.privateKey]: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
        };
        ssmSend.mockImplementation((cmd: { input: { Names: string[] } }) =>
            Promise.resolve({
                Parameters: cmd.input.Names.filter((n) => app[n]).map((n) => ({ Name: n, Value: app[n] })),
            }),
        );
        vi.useFakeTimers({ toFake: ["Date"], now: NOW });
        const fake = fakeGitHub({ coveralls: "2026-10-25T23:00:00Z" });
        // Every GitHub request takes 10 s of the run's clock.
        let requests = 0;
        vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
            if (new URL(url).hostname === "api.github.com") {
                requests++;
                vi.setSystemTime(Date.now() + 10_000);
            }
            return fake.fetch(url, init);
        });
        const { handler } = await import("../../src/handlers/collector.ts");
        const r = await handler(undefined, { getRemainingTimeInMillis: () => 240_000 });
        expect(r.skipped.some((s) => s.includes("time for GitHub is spent"))).toBe(true);
        // GitHub gets the first 120 s of the 240 s: 12 requests of 10 s (the App token's among them), then none.
        expect(requests).toBe(12);
        expect([...mem.items.keys()].some((k) => k.startsWith("PAGE#status"))).toBe(true);
    });

    it("answers a backfill invocation without the App by saying so, and writes nothing", async () => {
        const { handler } = await import("../../src/handlers/collector.ts");
        const r = await handler({ mode: "backfill", days: 28 }, { getRemainingTimeInMillis: () => 900_000 });
        expect(r).toEqual({ mode: "backfill", error: "github_app_not_set_up" });
        expect(mem.items.size).toBe(0);
        expect(docSend).not.toHaveBeenCalled();
    });
});
