/**
 * Fails on the style fidelity known failures that no open issue tracks: each listed element whose reasons cite no
 * issue, or cite only issues and pull requests that are closed. A known failure stays on the list until its issue is
 * fixed, so each one reported needs a new issue cited for it (a new reason record listing it), or a fix (#7015). It
 * asks GitHub for every cited number's state in one GraphQL query (`gh`). CI's Checks job runs it.
 *
 * An issue closed after the commit being checked counts as open: that commit could not have known of the closing, and
 * the merge that closed it usually takes the records off too. A full run tests a candidate fixed when the run starts,
 * so without this a pull request that closes an issue and drops its records in one merge fails every full run whose
 * candidate predates that merge (#11191).
 *
 *     npm run fidelity:issues
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { citedIssues, type KnownRecords, untrackedKnown } from "../test/fidelity/oracle/floors";

const FILES = ["test/fidelity/oracle-known-failures.json", "test/fidelity/baseline-scores.json"];

const files = FILES.map((path) => ({ path, records: JSON.parse(readFileSync(path, "utf8")) as KnownRecords }));
const cited = [...new Set(files.flatMap((f) => (f.records.reasons ?? []).flatMap((r) => citedIssues(r.reason))))];

const fields = cited
    .map(
        (n) =>
            `i${String(n)}: issueOrPullRequest(number: ${String(n)}) { ... on Issue { state closedAt } ... on PullRequest { state closedAt } }`,
    )
    .join(" ");
const query = `{ repository(owner: "graphty-org", name: "graphty-monorepo") { ${fields} } }`;
// a number that is neither an issue nor a pull request comes back null with an error beside the data; read the data
const res = spawnSync("gh", ["api", "graphql", "-f", `query=${query}`], { encoding: "utf8" });
const body = JSON.parse(res.stdout || "{}") as {
    data?: { repository?: Record<string, { state?: string; closedAt?: string | null } | null> };
};
const states = body.data?.repository;
if (states === undefined) {
    console.error(`gh api graphql failed: ${res.stderr}`);
    process.exit(1);
}
// the checked commit's committer date: when its tree was made, so an issue closed later was open as far as it knows
const committed = Date.parse(
    spawnSync("git", ["log", "-1", "--format=%cI", "HEAD"], { encoding: "utf8" }).stdout.trim(),
);
const openAtCommit = (s: { state?: string; closedAt?: string | null } | null | undefined): boolean =>
    s?.state === "OPEN" || (typeof s?.closedAt === "string" && Date.parse(s.closedAt) > committed);
const open = new Set(cited.filter((n) => openAtCommit(states[`i${String(n)}`])));

let failed = false;
for (const { path, records } of files) {
    const untracked = untrackedKnown({ ...records, reasons: records.reasons ?? [] }, open);
    const bySet = new Map<string, number>();
    for (const u of untracked) {
        const label = u.cited.length === 0 ? "no issue cited" : u.cited.map((n) => `#${String(n)}`).join(" ");
        bySet.set(label, (bySet.get(label) ?? 0) + 1);
    }
    console.log(`${path}: ${String(untracked.length)} known failures no open issue tracks`);
    failed ||= untracked.length > 0;
    for (const [label, count] of [...bySet].sort((a, b) => b[1] - a[1])) {
        console.log(`    ${String(count).padStart(5)}  ${label}`);
    }
}
if (failed) {
    console.error(
        "Each one needs an open issue: add a record to the file's reasons that lists it and cites the open issue tracking it, or fix it and take it off with npm run fidelity:ratchet",
    );
}
process.exitCode = failed ? 1 : 0;
