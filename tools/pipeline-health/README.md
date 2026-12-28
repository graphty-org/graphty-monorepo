# Pipeline health

The pipeline health dashboard shows how the graphty-monorepo build and release pipeline is doing right
now: whether master builds, how long pull requests take, how CI and its runners behave, which tests are
flaky, whether releases go out, what it all costs, what the maintainers' own machine is running, and
whether every data source is still reporting.

- **The page:** https://health.graphty.app
- **The data:** a public, read-only HTTP API (see "The read API").
- **For agents:** a read-only MCP server over the same API (see "The MCP server").

Everything here is read-only and public: the page and the API need no login, and nothing they show is
secret (runs, pull requests, test names and truncated failure messages are already public on GitHub).

## Reading the page

### Pages

A left navigation lists the overview, seven categories and Issues. Each category link carries a colored bar
with that category's state, so every page repeats the status line; Issues has no state and no bar.

| Page          | What it shows                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Overview      | Each category's state, the member that set it, the headline measures with sparklines, and the incidents of the last 24 hours.                                                                                                                                                                                                                                                                                                                                                                                                           |
| Master        | A minute-by-minute strip of master's builds, red spans with their cause and fix, and failures shared by several pull requests with suspect merges.                                                                                                                                                                                                                                                                                                                                                                                      |
| Pull requests | Where the time to merge goes (waiting for runners, checks, red and fixing, merging), and "Waiting on the owner". **Issue grouping** (fixing related issues in one pull request, design/ci/issue-grouping.md): issues closed per merged PR, merged PRs closing 2+ issues, runner-minutes per issue closed, grouped issues released as not part of their branch, and finished branches not opened.                                                                                                                                        |
| CI            | Why first attempts failed (shared, the change, flaky, infrastructure), hangs, reruns; **Runner-minutes per merge** by run kind; **Shard times**: median and p90 per shard against budget, and for full runs each test group's members added up per run against its test step's deadline (not OK past 80%), with the members slower than their `GROUP_MEMBER_SECONDS` entry; **Chronically failing jobs**, gating or not; **Allowed to fail, and failing**: each non-gating job's pass rate; and **Benchmarks**: each benchmark's trend. |
| Runners       | Running and queued jobs against the runner limit, who holds the runners, runs queued with no job, superseded runs still running. Under CI.                                                                                                                                                                                                                                                                                                                                                                                              |
| Local runs    | Test runs on the maintainers' machine: gate runs, local shard times, test-slot waits, local vs CI disagreement. Never judged. Under CI.                                                                                                                                                                                                                                                                                                                                                                                                 |
| Flaky tests   | **Hotspots**: where flaky failures cluster (group, family, shard, file, test, per 1,000 runs); **Quarantine**: the quarantine entries, if any.                                                                                                                                                                                                                                                                                                                                                                                          |
| Releases      | The lanes of the newest tested release candidate, every train attempt (including skipped ones), and the release workflows.                                                                                                                                                                                                                                                                                                                                                                                                              |
| Costs         | Money spent this month against budget, the projection to month-end, unit costs and spend by workflow. The LLM regression line is an estimate of CI's Gemini spend only (see "The LLM regression line").                                                                                                                                                                                                                                                                                                                                 |
| Data sources  | Each source's last write, its age limit, volume and last error; then "Not set up": what has no writer or token yet, and what unblocks it.                                                                                                                                                                                                                                                                                                                                                                                               |
| Issues        | Open issues now by type and priority; **Open bugs by priority** stacked, per day (28 d) or per week from Monday UTC (all) (the burn-down); bugs and all issues **opened vs closed** per day or week, closes split into completed and not planned, with opened less closed as a line; open issues by type; issues opened by type; and the oldest open critical and high bugs. Facts only, never judged.                                                                                                                                  |

Every row with a chevron drills down: to the run with its jobs, the pull request, or a test's history
(its flaky and failed results, newest first). The page, section and range are in the URL
(`#/ci/runners?range=6h`), so a link reproduces the view. The page reloads its data every 60 seconds
and says so in red when the data is over 15 minutes old. Times are UTC.

### Time picker

The picker on the overview and every category page is **1 h, 6 h or 24 h, default 1 h**. It sets the
window of the values, tables and counts on the page. It never changes a color: states are always judged
on the **last hour** (5-minute buckets), with the 6 h value (15-minute buckets) beside each one as the
trend. For noisy rates, red also needs the 6 h value past the threshold. 24 h is only the backdrop: the
faint part of each sparkline and the incident list.

Costs, Shard times and Hotspots are slow measures with their own **7 d / 28 d** choice; they never set a
category's color.

Issues has its own choice too: **28 d** (by UTC day, the default) or **all** (by week from Monday, from the first
issue). A type is an issue's first type label in the order bug, enhancement, documentation, research,
infrastructure, tracking, sonarqube, dead-links, ci-budget, intermittent, flaky; a priority its first
`priority:` label, most urgent first; an issue without one is counted as "no type" or "no priority". Labels are
read as they are now and applied to an issue's whole history, and a reopened issue counts as open since it was
first opened. Production issues are open bugs labeled `priority:critical`; that label also marks red full runs and
load-sensitive tests, so most of them are pipeline work. When GitHub's own open count differs from the page's, the
page says so: the store is missing issues until the all-issues backfill (below) has run.

### Colors and gray states

Green is on target, yellow between target and threshold, red past the threshold. Gray always means "the
dashboard cannot judge this", never "all is well":

| Label             | Meaning                                                                                |
| ----------------- | -------------------------------------------------------------------------------------- |
| NO DATA           | The source stopped writing or failed; drawn hatched, never as 0.                       |
| not set up        | The member has no writer or token yet; Data sources says what unblocks it.             |
| too few, n=X of Y | Fewer samples in the hour than the member's minimum; its 6 h value is shown beside it. |
| partial window    | The source's history covers only part of the window.                                   |
| IDLE              | Nothing happened that the member measures (for example, no local runs).                |
| slow measure      | A 7 d or 28 d value, shown but never judged.                                           |

Add `?fixtures` to the page URL (before the `#`) to draw the bundled sample data in `web/fixtures/`
instead of the live API; `?fixtures=gray` and `?fixtures=stale` show the gray and stale scenarios. A
FIXTURE DATA banner says when sample data is on screen. Fixtures work in the dev server and in a build made
with `VITE_HEALTH_FIXTURES=1`; the published page has none and ignores `?fixtures`.

## The read API

Base URL: the `ApiUrl` output of the `graphty-health` stack, today
https://bsn9dvawxd.execute-api.us-east-2.amazonaws.com. Every route is a public `GET`, throttled (20
requests/s, burst 40); a good answer carries `Cache-Control: public, max-age=60` (there is no server-side
cache). CORS allows https://health.graphty.app, plus the origin in the `devOrigin` cdk context when a deploy
sets one.

| Route                                                   | Returns                                                                      |
| ------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `/v1/health`                                            | Whether the API is up                                                        |
| `/v1/status`                                            | Each category's state and the last 24 h of episodes                          |
| `/v1/page/overview?range=1h\|6h\|24h`                   | The status, with each headline's value and sparkline                         |
| `/v1/page/<page>?range=1h\|6h\|24h`                     | One page: its members (value, SLA, state) and sections                       |
| `/v1/page/costs?range=7d\|28d`                          | The Costs page                                                               |
| `/v1/page/issues?range=28d\|1h\|6h\|1d\|7d\|all`        | The Issues page (default 28d)                                                |
| `/v1/page/ci/shards?range=7d\|28d&kind=full\|pr-bins`   | Shard times, for full runs or pull request runs                              |
| `/v1/page/flaky/hotspots?range=7d\|28d`                 | Flake hotspots                                                               |
| `/v1/page/runners/jobs?range=7d`                        | Runner history: 15-minute running, queued, longest queued and saturated time |
| `/v1/test-history?file=<f>[&test=<t>]&range=7d\|28d`    | One test file's (or test's) flaky and failed results                         |
| `/v1/page/flaky/test?file=<f>[&test=<t>]&range=7d\|28d` | The same, at the API path of each hotspot's `/flaky/test?...` link           |
| `/v1/run/<run id>`                                      | One workflow run with its jobs                                               |

`<page>` is `master`, `pull-requests`, `ci`, `runners`, `flaky`, `releases`, `data-sources` or
`local-runs`. The range defaults to `1h` (`7d` for Costs and the slow sections). A view with nothing
computed yet answers 503 `{"code": "no_data"}`. A test's history lists each event's time, run and attempt, GitHub
job key and shard, commit, pull request (if any), and its failure text or, for an unstable story, the two shots'
sha256 (`pictures`); a test with nothing stored answers 200 with no events and `family: null`.

Values are neutral facts: numbers with units, ids, ISO times in UTC, and `{ code, params }` statements
that the page turns into words. A missing number is `null`, never 0. The TypeScript types of every
response are in [`web/src/contract.ts`](web/src/contract.ts), whose `apiPath()` builds every path.

```bash
curl -s https://bsn9dvawxd.execute-api.us-east-2.amazonaws.com/v1/status
```

## The MCP server

[`mcp/server.mjs`](mcp/server.mjs) is a stdio MCP server that reads only the public routes above, so it
needs no credentials. The repository's root [`.mcp.json`](../../.mcp.json) registers it as
`pipeline-health` through [`mcp/start.mjs`](mcp/start.mjs):

```json
{ "mcpServers": { "pipeline-health": { "command": "node", "args": ["tools/pipeline-health/mcp/start.mjs"] } } }
```

It needs Node 22.18 or later and this package's dependencies, which `start.mjs` installs
(`pnpm install --frozen-lockfile` in this directory, output on stderr) the first time a checkout runs it. `HEALTH_API_URL` points it at another API (only its origin is used).

| Tool                                     | Returns                                                                                |
| ---------------------------------------- | -------------------------------------------------------------------------------------- |
| `health_status()`                        | Each category's state, the member that set it, the others not OK, and the last 24 h    |
| `category(name, range?)`                 | One page: its state, members and sections (Issues: `range` 28d or all)                 |
| `master(range?)`                         | Red spans, the full-run verdict, untested age, shared failures with suspects           |
| `runners(range?)`                        | Running and queued jobs against the limit, who holds the runners, saturation           |
| `release_lanes()`                        | The lanes of the newest tested candidate, train attempts and release workflows         |
| `pull_requests(number?, state?, range?)` | Pull request members and rows, filtered to one pull request or one member state        |
| `owner_queue()`                          | Pull requests waiting on the owner (screenshots, owner merges, `breaking-go`), and why |
| `flaky_hotspots(range?, level?, under?)` | Flake hotspots at one level (group, family, shard, file, test), worst first            |
| `test_history(file, test?, range?)`      | One test's (or file's) flaky and failed results, newest first                          |
| `shard_times(range?, kind?, shard?)`     | Shard median and p90 against budget, with top files, for `full` runs or `pr-bins`      |
| `ci_runs(range?)`                        | The CI page: runner wait, first-attempt failures and causes, hangs, reruns             |
| `run(runId)`                             | One workflow run with its jobs                                                         |
| `costs(month?)`                          | The Costs page; only the current month is served                                       |
| `sources()`                              | Each data source's last write, limit and state, and what is not set up                 |

Every result is small JSON: arrays are cut at 50 rows with `truncated: true`, sparklines are dropped,
and each result carries `freshness` (the age of the payload and of every source, with `stale: true` past
its limit). A route that does not answer becomes an error result naming the route. The data is up to 5
minutes old: confirm a fact on GitHub before acting on it.

## Where the data comes from

Three writers fill the backend; the page and the MCP server only read.

### The collector on AWS

A Lambda runs every 5 minutes. It signs in to GitHub as the read-only GitHub App
`graphty-pipeline-health` and reads workflow runs, jobs and steps, the jobs of every unfinished run,
pull requests, issues, master's state and the release lanes (from `release.yml`'s job results). Hourly
it reads the weekly stress run, the host matrix, npm and Coveralls; daily the money lines (AWS Cost
Explorer plus the rates in `config/rates.json`). Then it recomputes the 5-minute, 15-minute, hourly and
daily rollups and the page items the API serves, and sends the Pushover alerts.

Until the App's parameters are in SSM (below), the GitHub sources show "not set up" on Data sources.

At the end of each cycle it also decides whether to start one rolling screenshot slice
(`story-slices.yml`, design `design/visual-testing/early-capture.md` section 4b): only after a quiet half hour
on the runners, within the daily runner-minute caps in [`config/slices.json`](config/slices.json), and never
while a slice is in flight. Without the dispatch App's parameters, or with `dispatch` false there, it only logs
its decision (`slice` in the cycle's log line). Every 15 minutes it also reads the store's story captures for the CI and Releases
pages' rolling screenshot measures (the set's age, slice minutes against each cap, what slices cost other jobs,
the screenshot review lag, green-clean full runs, slots meeting an unapproved picture and nightly promotions
per day; design `design/visual-testing/early-capture.md`, plan step 6). They are slow measures: shown with their
targets, never judged into a page's state or alerted.

### CI

CI posts test results through [`tools/results/client.mjs`](../results/client.mjs): when the repository
variable `HEALTH_API_URL` is set, every write it sends to the results service (POST, PUT and DELETE) is also
sent to the health API, fire and forget (2 seconds at most; a failed post never fails a job), with the results
service's own paths and bodies. The benchmark jobs (ci.yml's Load Time Benchmarks, gpu.yml's T4 lane) post their numbers to
`POST /v1/benchmarks` through [`tools/results/post-benchmarks.mjs`](../results/post-benchmarks.mjs), which the
API takes only from master's workflows.

### The results service's copy

The health API also keeps the results service's own records (issue #3607), in `RS#` items of the same table, so
CI's `RESULTS_URL` can later name this API instead of the Cloudflare Worker. The ingest Lambda stores them from the
same requests, under the Worker's claim rules, and answers CI's writes as the Worker does: `POST /v1/invocations`
(`{ stored, kind, flaky, tracked }`), `/v1/failures`, `/v1/durations` (with `trend` and `lastSeen`), `/v1/sites`,
`/v1/verdicts`, and the routes only the results service has: `POST /v1/issues`, `/v1/channel-moves`, `/v1/hold`,
`/v1/base-checks` (and `DELETE`), `/v1/story-captures`, `/v1/story-reach` and `PUT /v1/durations/tests/<name>`. The
Results Lambda answers the reads, `GET /v1/plan`, `/v1/site`, `/v1/quarantine`, `/v1/candidate`,
`/v1/release-state`, `/v1/failures`, `/v1/durations/medians`, `/v1/durations/tests/<name>`, `/v1/story-captures`
and `/v1/story-reach`, with the Worker's query strings, answers and `{ "error": "..." }` refusals (see
[`tools/results-service/README.md`](../results-service/README.md)). Like every read here, they are public.

Where they differ from the Worker: records are kept 90 days (duration samples 31 days, story captures 7 days besides
each story's newest); a quarantine entry's `passes` are counted as master's runs are stored, not on read;
`passedWithInputs` looks only at the variant's newest 1,000 runs; duration samples are kept only for master's push
build and the full run (kinds `master` and `full`, the only ones whose trend files issues and whose medians are
read), so another kind's `trend` is empty; and a test duration history is one item, refused past 350 KB gzipped.
The failure signatures come from `tools/results-service/src/signature.js`, so a change there reaches AWS with the
next deploy of this directory.

A local token (the `HEALTH_LOCAL_TOKEN` of "The local token" below) writes what the Worker let a local token write,
and nothing more: `POST /v1/local/results/invocations` and `/v1/local/results/failures`, Worker bodies with ids under
`local.`, stored as kind `local`, which no plan counts as evidence. Every other route there answers 403, and CI's own
paths stay behind the JWT authorizer. `tools/results/client.mjs` sends a local run's writes there when `RESULTS_URL`
is `HEALTH_API_URL` and it is not in GitHub Actions; reads need no token here.

When this API cannot answer, CI goes on as it does when the Worker cannot: API Gateway's throttle (429), the daily
read and write budgets (429), a Lambda that fails, as every one does once the Budget action denies its role (500),
a paused project and no answer at all each leave the client with no answer, so it runs everything and excuses nothing
(`tools/results/results.test.mjs`, "fails open on every answer the AWS health API gives").

Each post carries a GitHub OIDC token with audience `graphty-health`, so the job needs
`permissions: id-token: write`. The API's JWT authorizer checks the token's signature, issuer
(`https://token.actions.githubusercontent.com`), audience (`graphty-health`, or the results service's
`graphty-results`) and expiry; the ingest Lambda then checks
the `repository`, `repository_id`, `job_workflow_ref` and `ref` claims against what that workflow may
write (pull request runs, or the listed workflows on master). A body is at most 1 MB (a test duration history 2 MB).

### The local collector

[`local/collector.mjs`](local/collector.mjs) posts this machine's test runs, each record once:

| Source in the main checkout                               | Route                        |
| --------------------------------------------------------- | ---------------------------- |
| `tmp/waits.jsonl` (each test run's slot hold: what, exit) | `POST /v1/local/push-runs`   |
| `tmp/waits.jsonl` (test and GPU slot waits)               | `POST /v1/local/waits`       |
| `tmp/test-ledger/records/<date>/*.json.gz` (history)      | `POST /v1/local/invocations` |
| `tmp/push-log.jsonl` (history)                            | `POST /v1/local/push-runs`   |
| `tmp/issue-round/grouping-metrics.jsonl` (daily ledger)   | `POST /v1/local/grouping`    |

Every test run on this machine holds a test slot (`tools/test-slots.mjs`), which logs the hold with what ran
(the package, or the shard family `tools/run-tests.sh` ran) and its exit code: those are the Local runs page's
runs and local time. No tool on master writes the test ledger or the push log any more (the retired push checks did); the collector
posts what they hold.
The grouping metrics line is appended once a day by issue-round (`tools/issue-groups.mjs metrics --append`). Only
these fields are posted, as the source `grouping-ledger` (age limit 48 hours): `issuesPerMergedPr` and `multiFixShare`
(the ledger counts a pull request's closing links and its commits' Fixes lines, so the dashboard never counts issues
itself), `ledger.releasedNotPartShare`, `ledger.ready`, `combinable` and `combinableBranches`. A field a line lacks is
not posted. Runner-minutes per issue closed is Runner-minutes per merge divided by the newest `issuesPerMergedPr`.

Host paths, gate logs, working directories and session ids are never posted. Every row has an id from
its content, so a retried post is harmless.

**The local token.** The `/v1/local/*` routes take a bearer token that the API knows only by its
SHA-256, kept in SSM as `/graphty-health/local-token-sha256`; any other token gets 401. Generate a
token, keep it in the main checkout's `.env` as `HEALTH_LOCAL_TOKEN` (or in the environment), and store
only its hash:

```bash
aws ssm put-parameter --profile graphty-deploy --region us-east-2 --type SecureString --overwrite \
  --name /graphty-health/local-token-sha256 --value "$(printf %s "$HEALTH_LOCAL_TOKEN" | sha256sum | cut -d' ' -f1)"
```

To rotate the token, store the new token's hash the same way. The API re-reads the hash at most five minutes
after it last read it, so the old token stops working within five minutes. If SSM cannot be read, a local
write gets 500 `internal`, not 401.

It also needs `HEALTH_API_URL` (the API's base URL), from the environment or `.env`.

```bash
node tools/pipeline-health/local/collector.mjs --dry-run   # counts and one example per kind, posts nothing
node tools/pipeline-health/local/collector.mjs --once      # post what is new, then exit
node tools/pipeline-health/local/collector.mjs --watch     # post what is new every 60 s
```

It runs under servherd from its live copy, the worktree `.worktrees/pipeline-health-local-live`, reading the
main checkout's `tmp/` (`--root`). `tools/live.sh pipeline-health-local <branch-or-commit>` merges a change into
that copy, runs `local/collector.test.mjs` and restarts the server (`tools/live-tools.json`):

```jsonc
servherd_start({ name: "pipeline-health-local", cwd: "<repo>/.worktrees/pipeline-health-local-live",
  command: "node tools/pipeline-health/local/collector.mjs --watch --root <repo>",
  env: { HEALTH_API_URL: "https://bsn9dvawxd.execute-api.us-east-2.amazonaws.com" } })
```

The token is `HEALTH_LOCAL_TOKEN`, from the server's environment or else the main checkout's `.env` (never printed).

Its cursor is `tmp/pipeline-health-local/cursor.json` in the main checkout. A failed post logs one line
and keeps the cursor, so the next pass sends the same rows; delete the cursor to post everything again.

### Cloud usage

Hourly, the collector reads what the cloud services were used for, by UTC day: from Cloudflare's GraphQL
analytics, each Worker's requests, D1 rows read and written, and R2 Class A and B operations and storage; from
CloudWatch, the table's consumed read and write units, Lambda invocations and the API's requests. Each is a row on
Costs: yesterday's use as a share of its daily allowance (Cloudflare's included monthly amount over 30, AWS's
allowance in `config/rates.json` `awsUsage`), yellow past 50%, red past 80% or when the last 7 days average more
than twice the 28 days before. The Cloudflare line on the money table adds what that usage costs past the plan
(`cloudflareUsage` in `config/rates.json`) and is projected to month-end against 5 USD. The Cloudflare rows need a
read-only API token with Account Analytics: Read in SSM; until then they show "not set up".

## Configuration

- [`config/slas.json`](config/slas.json): every member's target (`ok`) and red threshold (`fail`), its
  window, its minimum samples (`minN`), each data source's age limit, the runner limits, the pull
  request budgets and the daily write budget. Change a threshold here, not in code.
- [`config/slices.json`](config/slices.json): the screenshot slice dispatcher's caps, thresholds and
  kill switch (`dispatch`).
- [`config/rates.json`](config/rates.json): the money rates for Costs (T4 minutes, paid LLM runs, fixed
  monthly plans, Actions list prices), each with the date it was checked. A `null` rate shows NO DATA.
- SSM SecureStrings under `/graphty-health/`, read by the Lambdas. A member whose parameter is missing
  shows "not set up":

| Parameter                                                                    | Used for                                                           |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `/graphty-health/github-app/app-id`, `installation-id`, `private-key`        | The collector's GitHub App                                         |
| `/graphty-health/local-token-sha256`                                         | The local collector's token (its SHA-256, hex)                     |
| `/graphty-health/pushover/app-token`, `user-key`                             | Alerts                                                             |
| `/graphty-health/cloudflare/token`, `account-id`                             | Cloudflare usage and its bill on Costs (optional)                  |
| `/graphty-health/sentry/token`                                               | The Sentry line on Costs (optional)                                |
| `/graphty-health/results/url`, `token`                                       | The results store the slice dispatcher reads                       |
| `/graphty-health/release-scheduler/app-id`, `installation-id`, `private-key` | The App the slice dispatcher and the release scheduler dispatch as |

**When everything goes dark.** The backend stops itself before it costs money: a daily write budget
(past it, writes get 429 and Data sources turns red), a daily read budget of 500,000 DynamoDB read units for the
public reads (past it, the page, the MCP server and the results reads get 429 until midnight UTC), per-route API
throttling (reads 5 a second with bursts of 20, writes 20 with bursts of 100), a 50 USD monthly AWS Budget whose action denies
the Lambdas at 100%, and the AWS project's own spend limit. Any of them silences the collector; the
CloudWatch alarm `graphty-health-collector-dead-man` (no successful collector run in 20 minutes) emails
the SNS topic `graphty-health-alarms` when that happens.

## The LLM regression line

The Costs page's LLM regression line (`costs.llm`) estimates what CI spends on Gemini; it is not the Google bill. It
counts every paid step -- release.yml's `LLM regression tests` step, and the `Run the failing files` step of each
point of a bisect of the llm lane (bisect.yml's run name `Bisect (llm lane)`) -- with a passed, failed or canceled
conclusion, at a flat 0.94 USD each (`config/rates.json`, measured 2026-10-12 at about 194 calls of 0.00485 USD).
Local runs with the same key and any other use of the Google project are not counted. The member's value is the
projection to month-end; the money table shows the spend so far beside it.

## Backfill

To load the last 28 days of flaky tests, runs, jobs, pull requests and issues (it needs the GitHub App's
parameters):

```bash
aws lambda invoke --profile graphty-deploy --region us-east-2 --function-name graphty-health-backfill \
    --cli-binary-format raw-in-base64-out --payload '{"mode":"backfill","days":28}' /dev/stdout
```

The backfill also records each job's run kind, which "Runner-minutes per merge" needs: jobs stored before it was
recorded are left out of that measure until a backfill rewrites them.

A backfill that has finished, or whose cursors stand past the range, reads nothing when invoked again. To read the
range again and rewrite every row in it with what the collector records now (a job's run kind, whether its run was on
master), add `"restart": true` to the first call only; it drops the cursors and starts from yesterday:

```bash
aws lambda invoke --profile graphty-deploy --region us-east-2 --function-name graphty-health-backfill \
    --cli-binary-format raw-in-base64-out --payload '{"mode":"backfill","days":28,"restart":true}' /dev/stdout
```

Then invoke it without `restart` until it answers `"done": true`; passing `restart` again would start over each time.
From a workstation the same is `pnpm run backfill -- --days 28 --restart`.

Each call works for up to 15 minutes and answers `{"done": false, ...}` until the range is loaded;
invoke it again and it continues from its cursor. `AWS_PROFILE=graphty AWS_REGION=us-east-2 pnpm run
backfill -- --days 28` runs the same from a workstation. `-- --repair-days 2026-10-09,2026-10-11
--repair-workflows release.yml,bisect.yml` re-reads only those days' runs of those workflows, whatever the cursors
say: a backfill made before days were read an hour at a time kept only the newest 1,000 runs of a busier day. The
Lambda takes the same as `"repair": {"days": [...], "workflows": [...]}` in its payload. A repair keeps its own
cursor: invoke it again while it answers `"done": false` and it continues where it stopped; once done, the same
repair reads nothing, and a repair of other days or workflows starts from its beginning.

It loads newest first, so a call that stops early has loaded the most recent days. Flaky tests come first:
each warning annotation `[FLAKY]`, `[FLAKY-UNRELATED]` or `[QUARANTINED] ... failed and passed` that the test
shards leave on their check runs (the `Test`, `Story tests` and `Restricted CPU` jobs) becomes the same row the
live feed writes for that test, and a row already there is left alone. CI prints those annotations since
2026-10-22, when the quarantine began, so the flaky history starts then. Then runs and jobs from yesterday back,
then pull requests and issues.

The Issues page counts open issues over their whole history, so it needs every issue, not only those updated in the
last 28 days. `"issues": "all"` loads every issue of the repository, whatever its update time, and nothing else:

```bash
aws lambda invoke --profile graphty-deploy --region us-east-2 --function-name graphty-health-backfill \
    --cli-binary-format raw-in-base64-out --payload '{"mode":"backfill","issues":"all"}' /dev/stdout
```

It reads about 30 pages of 100 issues and answers `"done": true`; if it answers `"done": false`, invoke it again (it
rewrites the same rows). It marks no 5-minute bucket older than 28 days for a recompute, so old days' rollups are
never rebuilt from raw items. From a workstation: `pnpm run backfill -- --all-issues`.

## Running the tests and the page

```bash
cd tools/pipeline-health
pnpm install --frozen-lockfile
npx tsc --noEmit                         # infra/, src/ and test/
npx tsc --noEmit -p web                  # the page
npx vitest run                           # stack, handlers, model, SLA engine, views
node --test mcp/server.test.mjs          # the MCP server against a local fake of the API
node --test local/collector.test.mjs     # the local collector
pnpm run synth                           # the CloudFormation template builds, no credentials needed
```

The repository's `Pipeline health` workflow runs the type-check, the vitest suite and the synth on every
change to this directory.

To run the page locally, start a Vite dev server through servherd:

```jsonc
servherd_start({ name: "pipeline-health-web", cwd: "<repo>",
  command: "pnpm exec vite --config tools/pipeline-health/web/vite.config.ts",
  env: { PORT: "{{port}}", HOST: "{{hostname}}" } })
```

`VITE_HEALTH_API_URL` sets the API it reads (unset: the live API). The dev server reads it through its own
proxy at `/health-api`, so it works on any host and port without a CORS entry. `?fixtures` reads the
sample data in `web/fixtures/` instead. `vite preview` has no proxy and calls the API across origins: to
read live data from a preview, deploy with its origin as the cdk context `devOrigin` (in `cdk.json`).

### When the page cannot reach the API

The page then says the pipeline's state is UNKNOWN: it cannot tell a healthy pipeline from a broken one
without its data. It names the request that failed and the error, says whether `/v1/status` answered on
its own, and shows the last data this browser loaded for the view, with its age, if it has one.

- **"failed with no answer (Failed to fetch)"**: the browser got no usable answer. Either the request was
  blocked by CORS, because the page's origin is not one the API allows (CORS allows only
  https://health.graphty.app, plus the cdk context `devOrigin` when it is set for a `vite preview`; a dev server
  uses its proxy and needs no entry),
  or the network or the API is down. The browser console names which.
- **"answered HTTP 5xx"**: the API is up and the read Lambda failed; its CloudWatch log has the error.
- **"answered HTTP 404"**: the page asked for a route the deployed API does not have, usually a page newer
  than the last deploy.
- `/v1/status` answering while the view fails points at that view's route alone.

## The release scheduler

The Lambda `ReleaseScheduler`, invoked by the schedule `ReleaseSchedule` at 00:00, 06:00, 12:00 and 18:00 UTC,
starts the release train: it dispatches `release.yml` on master with `scheduled: "true"` and `mode: "full"` as the
graphty-release-scheduler GitHub App, the only clock that does (GitHub's own cron in release.yml runs hours late or
not at all). Each slot logs one JSON line, `{"releaseScheduler":"live","slot":...,"dispatched":true,"dispatch":{...}}`;
to check the slots, look up its log group in the stack (below) and filter on `"releaseScheduler"`. With
`RELEASE_DISPATCH_MODE` in `infra/health-stack.ts` set to `"dry-run"` it logs the dispatch and makes none. It
replaced a Cloudflare Worker that did the same, after a two-week dry run beside it (#3608).

It also has two other jobs. At 03:17 UTC the schedule `DeployKeyCheckSchedule` invokes it with
`{"check":"deploy-keys"}`: it reads the repository's deploy keys as the App (in dry run too) and logs
`{"deployKeyCheck":"ok"|"failed","writeKeyIds":[...]}`; the release key must be the only write key. When that check
fails, or a live dispatch fails, it opens an issue; when one with the same title is open, it comments on it only if
its report differs from the issue's newest comment (or its body), so a standing problem is reported once, not daily. In
dry run it opens nothing and logs `{"wouldFileIssue":{title,body,labels}}` instead. The alarm
`graphty-health-release-slot-missed` emails when no slot was logged for two 6-hour periods in a row.

## Deployment

Two CDK stacks in AWS account 494945606241, Region us-east-2: `graphty-health` (the table, API, Lambdas,
schedule, alarms and Budget) and `graphty-health-deploy` (a CodeBuild project that deploys
`graphty-health` on every master push touching this directory; the build deploys only `graphty-health`, so a
change to `infra/deploy-stack.ts` itself takes effect after `npx cdk deploy graphty-health-deploy --profile
graphty`). The page is published to
https://health.graphty.app by `.github/workflows/pipeline-health-pages.yml`.

### AWS access for agents

Agents use the profile `graphty-deploy` (IAM user `graphty-health-deployer`, a long-lived key), never the
owner's profile `graphty`, whose `aws login` session lasts at most 12 hours. `graphty-deploy` can read the
`graphty-health` stacks, invoke and describe the `graphty-health-*` Lambdas, read their logs and the table,
start the deploy build, write the `/graphty-health/*` parameters and run `cdk deploy`. It cannot list log
groups, and the Lambda and log group names carry CDK suffixes, so look the names up in the stack first:

```bash
aws cloudformation list-stack-resources --stack-name graphty-health --profile graphty-deploy --region us-east-2 \
    --query 'StackResourceSummaries[?ResourceType==`AWS::Logs::LogGroup`].PhysicalResourceId' --output text
aws logs filter-log-events --profile graphty-deploy --region us-east-2 \
    --log-group-name <graphty-health-CollectorLogs...> --start-time <epoch ms> --filter-pattern '"lastRun"'
```

Each collector cycle logs one `lastRun` line with what it read (`github`) and how many pages it wrote
(`pages`). An AccessDenied from `graphty-deploy` means the call is outside that list; the owner's profile
is needed only to change the user's policy (`tmp/aws-deploy-user.sh` in the main checkout) or to write the
table from a workstation.
