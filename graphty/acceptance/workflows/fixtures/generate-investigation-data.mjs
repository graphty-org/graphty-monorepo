#!/usr/bin/env node
/**
 * Writes the data files the financial-investigation, ownership and knowledge-graph workflow tests
 * open (flows/W121.mjs to flows/W150.mjs): seeded, so a rerun writes the same bytes. Each file's
 * planted facts are listed beside the function that writes it, and the tests check those facts.
 *
 *   node graphty/acceptance/workflows/fixtures/generate-investigation-data.mjs
 */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * A seeded random number generator (mulberry32): the same seed gives the same numbers on every machine.
 * @param seed the seed
 * @returns a function giving numbers in [0, 1)
 */
function seeded(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const pad = (n, width = 2) => String(n).padStart(width, "0");
const cell = (v) => {
    const text = v === null || v === undefined ? "" : String(v);
    return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

/**
 * Write a table.
 * @param name the file name beside this script
 * @param columns the header
 * @param rows the rows, each an array in the header's order
 * @param separator the column separator
 */
function table(name, columns, rows, separator = ",") {
    const lines = [columns.join(separator), ...rows.map((r) => r.map((v) => cell(v)).join(separator))];
    writeFileSync(join(here, name), lines.join("\n") + "\n");
}

const dataOf = (key, value) => `<data key="${key}">${value}</data>`;
const day = (start, plus) => new Date(Date.parse(start) + plus * 86_400_000).toISOString().slice(0, 10);

// ---------------------------------------------------------------- traced funds

/**
 * funds-accounts.csv (12 accounts ACC01..ACC12) and funds-transactions.csv (30 transactions).
 * Directed and acyclic, every transaction runs from one rank to the next: ACC12 (rank 0) > ACC01
 * (rank 1) > ACC02, ACC03 (rank 2) > ACC04..ACC07 (rank 3) > ACC08..ACC11 (rank 4). The seed
 * deposit ACC12 > ACC01 is 50,000 on 2024-01-05 (bank-a.pdf page 3), the largest amount. Three
 * pairs carry parallel transactions: ACC01 > ACC02 (2), ACC02 > ACC05 (3), ACC07 > ACC10 (2).
 * ACC05 is the capping account. Dates run 2024-01-05..2024-03-28.
 * @returns the transactions, for the bank files
 */
function funds() {
    const holders = ["R. Okafor", "L. Brandt", "Hollin Ltd", "M. Ito"];
    table(
        "funds-accounts.csv",
        ["id", "name", "holder", "opening_balance"],
        Array.from({ length: 12 }, (_, i) => [
            `ACC${pad(i + 1)}`,
            `Account ${pad(i + 1)}`,
            holders[i % 4],
            1000 * (i + 1),
        ]),
    );
    const pairs = [
        ["ACC12", "ACC01"],
        ["ACC01", "ACC02"],
        ["ACC01", "ACC02"],
        ["ACC01", "ACC03"],
        ["ACC02", "ACC04"],
        ["ACC02", "ACC05"],
        ["ACC02", "ACC05"],
        ["ACC02", "ACC05"],
        ["ACC02", "ACC06"],
        ["ACC02", "ACC07"],
        ["ACC03", "ACC04"],
        ["ACC03", "ACC05"],
        ["ACC03", "ACC06"],
        ["ACC03", "ACC07"],
        ["ACC04", "ACC08"],
        ["ACC04", "ACC09"],
        ["ACC04", "ACC10"],
        ["ACC05", "ACC08"],
        ["ACC05", "ACC09"],
        ["ACC05", "ACC10"],
        ["ACC05", "ACC11"],
        ["ACC06", "ACC08"],
        ["ACC06", "ACC09"],
        ["ACC06", "ACC10"],
        ["ACC06", "ACC11"],
        ["ACC07", "ACC08"],
        ["ACC07", "ACC09"],
        ["ACC07", "ACC10"],
        ["ACC07", "ACC10"],
        ["ACC07", "ACC11"],
    ];
    const channels = ["wire", "check", "cash"];
    const rows = pairs.map(([from, to], i) => [
        from,
        to,
        i === 0 ? 50_000 : 1000 + 500 * ((i * 7) % 30),
        i === 0 ? "2024-01-05" : day("2024-01-06", Math.round(((i - 1) * 82) / 28)),
        channels[i % 3],
        i < 15 ? "bank-a.pdf" : "bank-b.pdf",
        i === 0 ? 3 : 4 + i,
    ]);
    table(
        "funds-transactions.csv",
        ["from_account", "to_account", "amount", "date", "channel", "source_file", "source_page"],
        rows,
    );
    return rows;
}

/**
 * The bank records W126 rebuilds the flows from. funds-accounts-with-acc13.csv is
 * funds-accounts.csv plus ACC13 (13 rows; a new name, since funds-accounts.csv holds 12).
 * funds-bank-a.csv: the first 21 distinct transactions, one of them repeated exactly (22 rows), one
 * of them sent to ACC99, which no account row names. funds-bank-b.csv: the next 15 transactions,
 * source_file bank-b.pdf. funds-flows.csv: the 36 distinct rows of both banks in one table.
 * @param transactions funds-transactions.csv's rows
 */
function fundsBanks(transactions) {
    table(
        "funds-accounts-with-acc13.csv",
        ["id", "name", "holder", "opening_balance"],
        [
            ...Array.from({ length: 12 }, (_, i) => [
                `ACC${pad(i + 1)}`,
                `Account ${pad(i + 1)}`,
                ["R. Okafor", "L. Brandt", "Hollin Ltd", "M. Ito"][i % 4],
                1000 * (i + 1),
            ]),
            ["ACC13", "Account 13", "Hollin Ltd", 500],
        ],
    );
    const columns = ["from_account", "to_account", "amount", "date", "channel", "source_file", "source_page"];
    // 36 distinct rows: the 30 transactions and 6 more inside the same ranks
    const more = [
        ["ACC04", "ACC08", 2600, "2024-03-02", "wire", "bank-b.pdf", 41],
        ["ACC06", "ACC09", 3100, "2024-03-05", "cash", "bank-b.pdf", 42],
        ["ACC03", "ACC13", 1200, "2024-03-08", "check", "bank-b.pdf", 43],
        ["ACC06", "ACC09", 1900, "2024-03-12", "wire", "bank-b.pdf", 44],
        ["ACC04", "ACC08", 800, "2024-03-15", "cash", "bank-b.pdf", 45],
        ["ACC11", "ACC13", 650, "2024-03-20", "wire", "bank-b.pdf", 46],
    ];
    const all = [...transactions.map((r) => [...r]), ...more];
    // bank A's ninth row went to an account no account row names
    all[8][1] = "ACC99";
    const bankA = all.slice(0, 21).map((r) => [...r.slice(0, 5), "bank-a.pdf", r[6]]);
    const bankB = all.slice(21).map((r) => [...r.slice(0, 5), "bank-b.pdf", r[6]]);
    table("funds-bank-a.csv", columns, [...bankA.slice(0, 5), bankA[4], ...bankA.slice(5)]);
    table("funds-bank-b.csv", columns, bankB);
    table("funds-flows.csv", columns, [...bankA, ...bankB]);
}

// ---------------------------------------------------------------- authorized push payment scam

/**
 * app-mule-accounts.csv (31 rows: VICTIM and 30 accounts) and app-mule-payments.csv (36 rows). A
 * directed tree rooted at MULE-1: VICTIM pays MULE-1 9,500 at 2025-03-14T09:02; MULE-1 pays the
 * second-hop accounts ACC-B1..ACC-B4, each B pays three of ACC-C1..ACC-C12, each C pays one of
 * ACC-D1..ACC-D13 (ACC-C12 pays two; 30 tree payments). 4 payments between those accounts are
 * dated before 09:02 (unrelated earlier activity) and 2 more repeat a tree pair later in the day. Every account
 * banks with one of 5 banks.
 */
function appMule() {
    const banks = ["Northbank", "Coast Mutual", "Ferro Bank", "Lindqvist", "Quay Savings"];
    const accounts = ["MULE-1"];
    for (let b = 1; b <= 4; b++) accounts.push(`ACC-B${b}`);
    for (let c = 1; c <= 12; c++) accounts.push(`ACC-C${c}`);
    for (let d = 1; d <= 13; d++) accounts.push(`ACC-D${d}`);
    const bankOf = new Map(accounts.map((id, i) => [id, banks[i % 5]]));
    bankOf.set("VICTIM", "Northbank");
    table(
        "app-mule-accounts.csv",
        ["id", "receiving_bank"],
        ["VICTIM", ...accounts].map((id) => [id, bankOf.get(id)]),
    );
    const at = (minutes) => `2025-03-14T${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
    const channels = ["Faster Payments", "card", "transfer"];
    const rows = [["VICTIM", "MULE-1", 9500, at(9 * 60 + 2)]];
    for (let b = 1; b <= 4; b++) rows.push(["MULE-1", `ACC-B${b}`, 2300, at(9 * 60 + 20 + b * 5)]);
    for (let c = 1; c <= 12; c++) rows.push([`ACC-B${Math.ceil(c / 3)}`, `ACC-C${c}`, 700, at(11 * 60 + c * 7)]);
    for (let d = 1; d <= 13; d++) rows.push([`ACC-C${Math.min(d, 12)}`, `ACC-D${d}`, 600, at(14 * 60 + d * 9)]);
    // the earlier activity the window hides
    rows.push(
        ["ACC-C1", "ACC-D5", 120, at(8 * 60 + 10)],
        ["ACC-C4", "ACC-D9", 80, at(8 * 60 + 25)],
        ["ACC-D2", "ACC-D3", 45, at(8 * 60 + 40)],
        ["ACC-B3", "ACC-C1", 300, at(8 * 60 + 55)],
    );
    // the last payments of the day
    const lastOfDay = [
        ["ACC-B1", "ACC-C1", 150, at(16 * 60 + 45)],
        ["ACC-C12", "ACC-D12", 40, at(17 * 60 + 40)],
    ];
    rows.push(...lastOfDay);
    table(
        "app-mule-payments.csv",
        ["from", "to", "amount", "time", "channel", "receiving_bank"],
        rows.map((r, i) => [...r, channels[i % 3], bankOf.get(r[1])]),
    );
}

// ---------------------------------------------------------------- beneficial ownership

/**
 * ownership-entities.csv (41 rows): persons P01..P15 and companies C01..C23 and CUST-1, with P07
 * repeated under the same id and P11 "Maria Lind" written again as p11 "maria lind" (39 entities
 * once those two are fixed). P04, P09 and C14 are sanctioned. ownership-edges.csv (52 rows,
 * owner > owned): the chain P01 80% of C02, C02 60% of C03, C03 60% of CUST-1 (28.8% effective);
 * the cycle C20 > C21 > C20; CUST-1 sits 3-4 levels below its natural owners.
 * ownership-edges-v2.csv: the same rows with C03's share of CUST-1 changed to 70 and one new row
 * P30 > C02.
 */
function ownership() {
    const rand = seeded(123);
    const entities = [];
    for (let p = 1; p <= 15; p++) {
        const id = `P${pad(p)}`;
        entities.push([id, p === 11 ? "Maria Lind" : `Person ${pad(p)}`, "person", [4, 9].includes(p)]);
        if (p === 7) entities.push([id, "Person 07", "person", false]);
        if (p === 11) entities.push(["p11", "maria lind", "person", false]);
    }
    for (let c = 1; c <= 23; c++) entities.push([`C${pad(c)}`, `Company ${pad(c)}`, "company", c === 14]);
    entities.push(["CUST-1", "Customer One Ltd", "company", false]);
    table("ownership-entities.csv", ["id", "name", "kind", "sanctioned"], entities);

    const rows = [
        ["P01", "C02", 80],
        ["C02", "C03", 60],
        ["C03", "CUST-1", 60],
        ["C20", "C21", 50],
        ["C21", "C20", 30],
        ["C04", "CUST-1", 25],
        ["C05", "C04", 70],
        ["P02", "C05", 90],
        ["C06", "CUST-1", 15],
        ["C07", "C06", 55],
        ["C08", "C07", 65],
        ["P03", "C08", 100],
        ["P04", "C03", 40],
        ["P05", "C02", 20],
    ];
    // the rest: persons own companies, lower-numbered companies own higher ones (no other cycle)
    while (rows.length < 52) {
        const ownerIsPerson = rand() < 0.4;
        const owned = 9 + Math.floor(rand() * 15);
        if (owned > 23 || owned === 20 || owned === 21) continue;
        const owner = ownerIsPerson
            ? `P${pad(1 + Math.floor(rand() * 15))}`
            : `C${pad(9 + Math.floor(rand() * (owned - 9)))}`;
        if (owner === `C${pad(owned)}` || rows.some((r) => r[0] === owner && r[1] === `C${pad(owned)}`)) continue;
        rows.push([owner, `C${pad(owned)}`, 5 + Math.floor(rand() * 90)]);
    }
    const controls = ["shares", "voting", "board"];
    const full = rows.map((r, i) => [
        ...r,
        controls[i % 3],
        day("2019-01-01", i * 37),
        i % 5 === 0 ? day("2025-06-30", i) : "",
        `filing-${pad(i + 1, 3)}.pdf`,
    ]);
    const columns = ["owner", "owned", "share", "control_type", "start", "end", "source_filing"];
    table("ownership-edges.csv", columns, full);
    const v2 = full.map((r) => (r[0] === "C03" && r[1] === "CUST-1" ? [r[0], r[1], 70, ...r.slice(3)] : r));
    v2.push(["P30", "C02", 10, "shares", "2025-09-01", "", "filing-053.pdf"]);
    table("ownership-edges-v2.csv", columns, v2);
}

// ---------------------------------------------------------------- financial intelligence across filers

/**
 * fiu-subjects-a.csv (30 subjects S-01..S-30, filer Bank A), fiu-links-a.csv (40 undirected links)
 * and fiu-subjects-b.csv (12 subjects, filer Bank B). Two clusters: S-01..S-22, whose halves
 * S-01..S-11 and S-12..S-22 meet only through the facilitator S-07, and S-23..S-30. Bank B names
 * S-03, S-08, S-15, S-24 and S-28 exactly, S-05 and S-10 spelled differently ("S 05", "S-010"),
 * and 5 new subjects B-01..B-05. Six subjects have no lat/lon: S-02, S-13, S-19, S-26 and B-02,
 * B-04.
 */
function fiu() {
    const rand = seeded(125);
    const noPlace = new Set(["S-02", "S-13", "S-19", "S-26", "B-02", "B-04"]);
    const occupations = ["accountant", "driver", "trader", "student", "director"];
    const subject = (id, i, filer, report) => [
        id,
        `Subject ${id}`,
        day("1960-01-01", i * 400),
        occupations[i % 5],
        noPlace.has(id) ? "" : (38 + rand() * 12).toFixed(4),
        noPlace.has(id) ? "" : (-9 + rand() * 30).toFixed(4),
        report,
        filer,
    ];
    const columns = ["id", "name", "dob", "occupation", "lat", "lon", "report_id", "filer"];
    table(
        "fiu-subjects-a.csv",
        columns,
        Array.from({ length: 30 }, (_, i) => subject(`S-${pad(i + 1)}`, i, "Bank A", `SAR-A-${pad(1 + (i % 6))}`)),
    );
    const b = ["S-03", "S-08", "S-15", "S-24", "S-28", "S 05", "S-010", "B-01", "B-02", "B-03", "B-04", "B-05"];
    table(
        "fiu-subjects-b.csv",
        columns,
        b.map((id, i) => subject(id, i + 40, "Bank B", `SAR-B-${pad(1 + (i % 3))}`)),
    );
    const links = [];
    const add = (from, to) =>
        links.push([
            from,
            to,
            `SAR-A-${pad(1 + (links.length % 6))}`,
            ["payment", "shared address", "phone"][links.length % 3],
        ]);
    const s = (n) => `S-${pad(n)}`;
    // left half S-01..S-11 (S-07 among them): a ring and chords
    for (let i = 1; i <= 11; i++) add(s(i), s((i % 11) + 1));
    // right half S-12..S-22: a ring and chords, joined to the left only through S-07
    for (let i = 12; i <= 22; i++) add(s(i), s(i === 22 ? 12 : i + 1));
    add(s(7), s(12));
    add(s(7), s(17));
    // the small cluster S-23..S-30: a ring
    for (let i = 23; i <= 30; i++) add(s(i), s(i === 30 ? 23 : i + 1));
    const chords = [
        [1, 5],
        [2, 9],
        [3, 10],
        [13, 18],
        [14, 20],
        [16, 21],
        [24, 28],
        [25, 29],
    ];
    for (const [x, y] of chords) if (links.length < 40) add(s(x), s(y));
    table("fiu-links-a.csv", ["from", "to", "report_id", "kind"], links.slice(0, 40));
}

// ---------------------------------------------------------------- insurance claims

const claim = (n) => `CLM-${pad(n, 4)}`;

// The other claims' parties: [the draw's upper cut, how many to pick from, the party, its role].
const OTHER_PARTIES = [
    [0.6, 37, (k) => `PER-${pad(4 + k)}`, "claimant"],
    [0.75, 4, (k) => `G-${2 + k}`, "repairer"],
    [0.85, 5, (k) => `SOL-${1 + k}`, "solicitor"],
    [0.93, 4, (k) => `PAY-${2 + k}`, "payout"],
    [1, 4, (k) => `PH-${2 + k}`, "phone"],
];

/**
 * claims-nodes.csv's rows.
 * @param rand the seeded generator
 * @returns the rows
 */
function claimNodes(rand) {
    const nodes = [];
    for (let n = 1; n <= 120; n++) {
        const ring = n >= 42 && n <= 50;
        const month = ring ? 1 + ((n - 42) % 12) : 1 + Math.floor(rand() * 24);
        const year = ring || month > 12 ? 2024 : 2023;
        nodes.push([
            claim(n),
            "claim",
            `Claim ${n}`,
            `${year}-${pad(((month - 1) % 12) + 1)}-15`,
            n % 3 === 0 ? "open" : "paid",
            (51 + rand()).toFixed(4),
            (-1 + rand()).toFixed(4),
        ]);
    }
    for (let p = 1; p <= 40; p++) nodes.push([`PER-${pad(p)}`, "person", `Person ${pad(p)}`, "", "", "", ""]);
    for (let g = 1; g <= 5; g++) nodes.push([`G-${g}`, "garage", `Garage ${g}`, "", "", "", ""]);
    for (let x = 1; x <= 5; x++) nodes.push([`SOL-${x}`, "solicitor", `Solicitor ${x}`, "", "", "", ""]);
    for (let x = 1; x <= 5; x++) nodes.push([`PAY-${x}`, "payout", `Payout ${x}`, "", "", "", ""]);
    for (let x = 1; x <= 5; x++) nodes.push([`PH-${x}`, "phone", `+44 7700 9000${x}`, "", "", "", ""]);
    return nodes;
}

/**
 * claims-nodes.csv (180 rows) and claims-links.csv (420 undirected links), claims-watchlist.csv (6
 * rows, 4 of them naming parties in the graph). Kinds: 120 claims CLM-0001..CLM-0120 (claim_date
 * 2023-01..2024-12, status, lat, lon), 40 persons, the garage G-1 and 4 more garages, 5
 * solicitors, 5 payout accounts, 5 phones. G-1 is linked to 100 claims. The ring: claims
 * CLM-0042..CLM-0050 (dated 2024) all linked to persons PER-01, PER-02, PER-03, the phone PH-1 and
 * the payout account PAY-1; once G-1 is hidden those 14 nodes are a component of their own.
 */
function claims() {
    const rand = seeded(127);
    table("claims-nodes.csv", ["id", "kind", "name", "claim_date", "status", "lat", "lon"], claimNodes(rand));

    const links = [];
    const seen = new Set();
    const link = (a, b, role) => {
        const key = [a, b].sort().join(" ");
        if (seen.has(key)) return false;
        seen.add(key);
        links.push([a, b, role]);
        return true;
    };
    for (let n = 42; n <= 50; n++) {
        for (const p of ["PER-01", "PER-02", "PER-03"]) link(claim(n), p, "claimant");
        link(claim(n), "PH-1", "phone");
        link(claim(n), "PAY-1", "payout");
    }
    // G-1 repairs 100 claims, the ring's among them
    for (let n = 1; n <= 100; n++) link(claim(n), "G-1", "repairer");
    // the other claims' parties: never the ring's persons, phone or payout account
    while (links.length < 420) {
        const c = claim(1 + Math.floor(rand() * 120));
        if (c >= claim(42) && c <= claim(50)) continue;
        const r = rand();
        const [, count, party, role] = OTHER_PARTIES.find(([cut]) => r < cut);
        link(c, party(Math.floor(rand() * count)), role);
    }
    table("claims-links.csv", ["from", "to", "role"], links);
    table(
        "claims-watchlist.csv",
        ["id", "list_name"],
        [
            ["PER-02", "fraud register"],
            ["PH-1", "fraud register"],
            ["SOL-3", "regulator alert"],
            ["PAY-1", "mule accounts"],
            ["PER-99", "fraud register"],
            ["X-1", "regulator alert"],
        ],
    );
}

// ---------------------------------------------------------------- healthcare providers

/**
 * providers.csv (240 providers PRV-001..PRV-240: type, region, billing) and
 * patient-provider-claims.csv (1,800 patient, provider, year rows). PRV-013 shares 48 patients with
 * each of PRV-014..PRV-025 (the high-sharing outlier) and one patient with each of PRV-050..PRV-069
 * (degree 32, the largest); every other patient sees two providers of one group (PRV-030..PRV-119
 * or PRV-130..PRV-199), so the linked providers fall into components.
 */
function providers() {
    const rand = seeded(128);
    const types = ["clinic", "lab", "pharmacy", "physician"];
    table(
        "providers.csv",
        ["id", "type", "region", "billing"],
        Array.from({ length: 240 }, (_, i) => [
            `PRV-${pad(i + 1, 3)}`,
            types[i % 4],
            ["north", "south", "east", "west"][Math.floor(i / 60)],
            Math.round(20_000 + rand() * 480_000),
        ]),
    );
    const rows = [];
    // PRV-013's 48 patients each also see every one of PRV-014..PRV-025
    for (let p = 1; p <= 48; p++)
        for (let q = 13; q <= 25; q++) rows.push([`PAT-${pad(p, 4)}`, `PRV-${pad(q, 3)}`, 2020 + (p % 5)]);
    // 20 more patients each see PRV-013 and one of PRV-050..PRV-069: weak ties, one patient each
    for (let k = 0; k < 20; k++) {
        rows.push([`PAT-${pad(49 + k, 4)}`, "PRV-013", 2023], [`PAT-${pad(49 + k, 4)}`, `PRV-${pad(50 + k, 3)}`, 2023]);
    }
    // the rest: patients seeing two providers inside one of two groups, PRV-030..PRV-119 and PRV-130..PRV-199
    let patient = 69;
    while (rows.length < 1800) {
        const group = rand() < 0.5 ? 30 : 130;
        const a = group + Math.floor(rand() * 90);
        const b = group + Math.floor(rand() * 90);
        if (a === b) continue;
        const first = [`PAT-${pad(patient, 4)}`, `PRV-${pad(a, 3)}`, 2020 + Math.floor(rand() * 5)];
        rows.push(first, [`PAT-${pad(patient, 4)}`, `PRV-${pad(b, 3)}`, 2020 + Math.floor(rand() * 5)]);
        patient += 1;
    }
    table("patient-provider-claims.csv", ["patient", "provider", "year"], rows);
}

// ---------------------------------------------------------------- GraphRAG index

/**
 * graphrag-index.graphml's relationships, as [entity, entity] number pairs.
 * @param rand the seeded generator
 * @returns the pairs
 */
function graphragEdges(rand) {
    const edges = [];
    const seen = new Set();
    const edge = (a, b) => {
        const key = a < b ? `${a} ${b}` : `${b} ${a}`;
        if (a === b || seen.has(key)) return false;
        seen.add(key);
        edges.push([a, b]);
        return true;
    };
    // islands: E-0901..E-1200 in pairs
    for (let n = 901; n <= 1200; n += 2) edge(n, n + 1);
    // the path between the two cited entities
    edge(101, 207);
    edge(207, 208);
    edge(208, 103);
    edge(102, 101);
    // THE COMPANY linked to 400 entities of the main body (never 101, 103, 207 or 208)
    const avoid = new Set([101, 103, 207, 208]);
    let linked = 0;
    let n = 1;
    while (linked < 400) {
        n += 1;
        if (!avoid.has(n) && edge(1, n)) linked += 1;
    }
    // the main body E-0002..E-0900: a chain keeps it one component; random edges, keeping E-0101 and
    // E-0103 at least 3 apart (neither gets another edge)
    for (let n = 2; n < 900; n++) if (!avoid.has(n) && !avoid.has(n + 1)) edge(n, n + 1);
    edge(206, 207);
    edge(208, 209);
    while (edges.length < 1900) {
        const a = 2 + Math.floor(rand() * 899);
        const b = 2 + Math.floor(rand() * 899);
        if (avoid.has(a) || avoid.has(b)) continue;
        edge(a, b);
    }
    return edges;
}

/**
 * graphrag-index.graphml: a GraphRAG graph.graphml snapshot, 1,200 entities and 1,900 undirected
 * relationships. Entities E-0001..E-1200 with title, type, description, degree, community_level_0
 * (8 values), community_level_1 (30 values: L1-00..L1-29), community_report (the level-1 community's
 * report title) and text_unit_ids. Planted: THE COMPANY (E-0001) linked to 400 entities; 150
 * two-node islands (E-0901..E-1200, paired); the label pair OPENAI (E-0010) and OpenAI (E-0011)
 * as two nodes; the cited entities E-0101, E-0102, E-0103, where E-0101 and E-0103 are joined
 * by the 3-edge path E-0101 - E-0207 - E-0208 - E-0103 and by no shorter one.
 */
function graphrag() {
    const rand = seeded(129);
    const types = ["ORGANIZATION", "PERSON", "GEO", "EVENT"];
    const id = (n) => `E-${pad(n, 4)}`;
    const titles = new Map([
        [1, "THE COMPANY"],
        [10, "OPENAI"],
        [11, "OpenAI"],
    ]);
    const edges = graphragEdges(rand);
    const degree = new Map();
    for (const [a, b] of edges) {
        degree.set(a, (degree.get(a) ?? 0) + 1);
        degree.set(b, (degree.get(b) ?? 0) + 1);
    }
    const level1 = (n) => (n === 1 ? 0 : Math.floor(((n - 1) * 30) / 1200));
    const esc = (s) => String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
    const keys = [
        ["title", "string"],
        ["type", "string"],
        ["description", "string"],
        ["degree", "int"],
        ["community_level_0", "string"],
        ["community_level_1", "string"],
        ["community_report", "string"],
        ["text_unit_ids", "string"],
    ];
    const lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<graphml xmlns="http://graphml.graphdrawing.org/xmlns">',
        ...keys.map(([k, t]) => `  <key id="${k}" for="node" attr.name="${k}" attr.type="${t}"/>`),
        '  <key id="description_e" for="edge" attr.name="description" attr.type="string"/>',
        '  <key id="weight" for="edge" attr.name="weight" attr.type="double"/>',
        '  <graph id="G" edgedefault="undirected">',
    ];
    for (let n = 1; n <= 1200; n++) {
        const l1 = level1(n);
        const values = {
            title: titles.get(n) ?? `ENTITY ${pad(n, 4)}`,
            type: n === 1 || n === 10 || n === 11 ? "ORGANIZATION" : types[n % 4],
            description: `Description of entity ${pad(n, 4)}.`,
            degree: degree.get(n) ?? 0,
            community_level_0: `L0-${Math.floor(l1 / 4)}`,
            community_level_1: `L1-${pad(l1)}`,
            community_report: `Report on community L1-${pad(l1)}`,
            text_unit_ids: `tu-${pad(n, 4)}a|tu-${pad(n, 4)}b`,
        };
        lines.push(`    <node id="${id(n)}">${keys.map(([k]) => dataOf(k, esc(values[k]))).join("")}</node>`);
    }
    edges.forEach(([a, b], i) =>
        lines.push(
            `    <edge id="r${i}" source="${id(a)}" target="${id(b)}"><data key="description_e">relates ${id(a)} to ${id(b)}</data><data key="weight">${1 + (i % 10)}</data></edge>`,
        ),
    );
    lines.push("  </graph>", "</graphml>");
    writeFileSync(join(here, "graphrag-index.graphml"), lines.join("\n") + "\n");
}

// ---------------------------------------------------------------- LLM-extracted graph

/**
 * llm-entities.csv (1,000 rows, keyed by title) and llm-relationships.csv (1,500 rows). 25 titles
 * occur twice differing only in case ("Entity 0001" / "ENTITY 0001", both with a description). 40
 * rows hold two types joined by "|". 260 rows have an empty description; every other description
 * is distinct, so 740 rows (715 entities once the 25 pairs are merged) have one. THE COMPANY has
 * degree 300; 80 entities have no relationship; 60 two-node islands.
 */
function llm() {
    const types = ["PERSON", "ORGANIZATION", "GEO", "EVENT"];
    const rows = [["THE COMPANY", "ORGANIZATION", "A boilerplate company named in most chunks.", "tu-0000"]];
    // 975 distinct entities after THE COMPANY: titles Entity 0001..Entity 0974
    for (let n = 1; n <= 974; n++) {
        const title = `Entity ${pad(n, 4)}`;
        const type = n <= 40 ? `${types[n % 4]}|${types[(n + 1) % 4]}` : types[n % 4];
        // empty descriptions: Entity 0715..Entity 0974 (260); the 25 case pairs are 0001..0025
        rows.push([title, type, n >= 715 ? "" : `Extracted description ${n} of ${title}.`, `tu-${pad(n, 4)}`]);
    }
    for (let n = 1; n <= 25; n++)
        rows.push([
            `ENTITY ${pad(n, 4)}`,
            types[n % 4],
            `Upper-case duplicate ${n} of Entity ${pad(n, 4)}.`,
            `tu-9${pad(n, 3)}`,
        ]);
    table("llm-entities.csv", ["title", "type", "description", "text_unit_ids"], rows);

    const rels = [];
    const t = (n) => `Entity ${pad(n, 4)}`;
    // THE COMPANY to Entity 0001..0300
    for (let n = 1; n <= 300; n++) rels.push(["THE COMPANY", t(n), "mentions", 1]);
    // islands: Entity 0855..0974 in 60 pairs
    for (let n = 855; n <= 974; n += 2) rels.push([t(n), t(n + 1), "pairs with", 2]);
    // isolated: Entity 0775..0854 (80) get nothing; the rest, Entity 0001..0774, a chain and chords
    for (let n = 1; n < 774 && rels.length < 1500; n++) rels.push([t(n), t(n + 1), "follows", 3]);
    const chords = 1500 - rels.length;
    for (let n = 1; n <= chords; n++) rels.push([t(n), t(((n * 37) % 773) + 1), "cites", 1]);
    table("llm-relationships.csv", ["source", "target", "description", "weight"], rels);
}

// ---------------------------------------------------------------- property-graph knowledge graph

/**
 * kg-nodes.csv (Neo4j admin-import shape, 2,000 rows: Person 800, Company 500, Product 400, Place
 * 300) and kg-rels.csv (3,500 rows: WORKS_AT, MAKES, LOCATED_IN, KNOWS). kg-nodes-prev.csv: the last
 * rebuild, without the 30 newest Products (Product 0371..0400) and with 12 Places that are gone
 * now (Old place 01..12).
 */
function kg() {
    const rand = seeded(131);
    const nodes = [];
    const groups = [
        ["Person", 800],
        ["Company", 500],
        ["Product", 400],
        ["Place", 300],
    ];
    for (const [label, count] of groups)
        for (let n = 1; n <= count; n++)
            nodes.push([`${label.toLowerCase()}-${pad(n, 4)}`, `${label} ${pad(n, 4)}`, label]);
    table("kg-nodes.csv", ["id:ID", "name", ":LABEL"], nodes);
    const prev = nodes.filter((r) => !(r[2] === "Product" && Number(r[0].slice(-4)) > 370));
    for (let n = 1; n <= 12; n++) prev.push([`oldplace-${pad(n, 4)}`, `Old place ${pad(n)}`, "Place"]);
    table("kg-nodes-prev.csv", ["id:ID", "name", ":LABEL"], prev);
    const pick = (label, count) => `${label}-${pad(1 + Math.floor(rand() * count), 4)}`;
    const rels = [];
    for (let n = 1; n <= 800; n++) rels.push([`person-${pad(n, 4)}`, pick("company", 500), "WORKS_AT"]);
    for (let n = 1; n <= 400; n++) rels.push([pick("company", 500), `product-${pad(n, 4)}`, "MAKES"]);
    for (let n = 1; n <= 500; n++) rels.push([`company-${pad(n, 4)}`, pick("place", 300), "LOCATED_IN"]);
    while (rels.length < 3500) rels.push([pick("person", 800), pick("person", 800), "KNOWS"]);
    table("kg-rels.csv", [":START_ID", ":END_ID", ":TYPE"], rels);
}

// ---------------------------------------------------------------- agent memory

/**
 * memory-nodes.csv (150 rows: entities, episodes, communities) and memory-facts.csv (300 rows).
 * Alice (N-001) WORKS_AT Acme (N-002) as fact F-1, valid 2024-01-10 to 2024-06-01, then WORKS_AT
 * Globex (N-003) as fact F-2 from 2024-06-01, open-ended. The episode E-0042 MENTIONS Alice (valid
 * 2024-01-10) and Globex. Every fact is valid from 2024-01-01 on, so at T = 2024-03-01 the shown
 * facts are those with valid_at <= T and invalid_at empty or after T.
 */
function memory() {
    const rand = seeded(133);
    const nodes = [
        ["N-001", "Alice", "entity", "a person the agent talks to"],
        ["N-002", "Acme", "entity", "a company"],
        ["N-003", "Globex", "entity", "a company"],
        ["E-0042", "Episode 42", "episode", "Alice said she moved from Acme to Globex."],
    ];
    for (let n = 4; n < 140; n++) nodes.push([`N-${pad(n, 3)}`, `Entity ${n}`, "entity", `entity ${n}`]);
    for (let n = 1; n <= 5; n++) nodes.push([`E-${pad(n, 4)}`, `Episode ${n}`, "episode", `episode ${n}`]);
    for (let n = 1; n <= 5; n++) nodes.push([`C-${pad(n, 3)}`, `Community ${n}`, "community", `community ${n}`]);
    table("memory-nodes.csv", ["id", "name", "kind", "content"], nodes);
    const facts = [
        ["N-001", "N-002", "Alice WORKS_AT Acme", "2024-01-10", "2024-06-01", "2024-01-10", "", "E-0001", "F-1"],
        ["N-001", "N-003", "Alice WORKS_AT Globex", "2024-06-01", "", "2024-06-02", "", "E-0042", "F-2"],
        ["E-0042", "N-001", "MENTIONS", "2024-01-10", "", "2024-01-10", "", "E-0042", "F-3"],
        ["E-0042", "N-003", "MENTIONS", "2024-06-01", "", "2024-06-02", "", "E-0042", "F-4"],
        ["N-001", "N-010", "Alice KNOWS Entity 10", "2024-02-01", "", "2024-02-01", "", "E-0002", "F-5"],
    ];
    const entities = nodes.filter((r) => r[2] === "entity").map((r) => r[0]);
    let f = 5;
    while (facts.length < 300) {
        f += 1;
        const a = entities[3 + Math.floor(rand() * (entities.length - 3))];
        const b = entities[3 + Math.floor(rand() * (entities.length - 3))];
        if (a === b) continue;
        const valid = day("2024-01-01", Math.floor(rand() * 300));
        const ends = rand() < 0.3 ? day(valid, 30 + Math.floor(rand() * 120)) : "";
        facts.push([a, b, `fact ${f}`, valid, ends, valid, "", `E-${pad(1 + (f % 40), 4)}`, `F-${f}`]);
    }
    table(
        "memory-facts.csv",
        ["from", "to", "fact", "valid_at", "invalid_at", "created_at", "expired_at", "episode_id", "fact_id"],
        facts,
    );
}

// ---------------------------------------------------------------- ontology

/**
 * Each term's is_a parents in one release.
 * @param version 1 or 2
 * @returns term number to parent numbers
 */
function ontologyParents(version) {
    // the tree: level sizes 1, 3, 6, 12, 18, 20 = 60; each term's parent is in the level above
    const sizes = [1, 3, 6, 12, 18, 20];
    const parent = new Map();
    let next = 1;
    let above = [];
    for (const size of sizes) {
        const level = [];
        for (let i = 0; i < size; i++) {
            const n = next++;
            level.push(n);
            if (above.length > 0) parent.set(n, [above[i % above.length]]);
        }
        above = level;
    }
    // T:0030 sits under T:0010 in v1 (whatever the generic tree said); its children T:0031..T:0034
    parent.set(30, [10]);
    for (const c of [31, 32, 33, 34]) parent.set(c, [30]);
    if (version === 2) {
        parent.set(30, [11]);
        parent.set(42, [...parent.get(42), 38]);
    }
    return parent;
}

/**
 * One [Term] frame's lines.
 * @param n the term's number
 * @param version 1 or 2
 * @param parent ontologyParents(version)
 * @returns the lines
 */
function termLines(n, version, parent) {
    const id = (k) => `T:${pad(k, 4)}`;
    const name = n === 50 && version === 2 ? "renamed term fifty" : `term ${n}`;
    const lines = ["[Term]", `id: ${id(n)}`, `name: ${name}`];
    for (const [k, p] of (parent.get(n) ?? []).entries()) {
        const inferred = version === 2 && n >= 50 && n <= 57 && k === 0 ? ' {is_inferred="true"}' : "";
        lines.push(`is_a: ${id(p)}${inferred} ! term ${p}`);
    }
    if (n > 40 && n % 4 === 0) lines.push(`relationship: part_of ${id(n - 20)} ! term ${n - 20}`);
    lines.push("");
    return lines;
}

/**
 * ontology-v1.obo and ontology-v2.obo: 60 terms T:0001..T:0060 in a 6-level is_a hierarchy rooted
 * at T:0001, plus part_of relationships from T:0044, T:0048, ... T:0060 to the term 20 below. In
 * v2: the subtree under T:0030 (T:0030 and its children T:0031..T:0034) moved from parent T:0010
 * to T:0011, T:0042 gained a second parent (T:0038), T:0050's name changed, and the first is_a of
 * T:0050..T:0057 (8 clauses) carries {is_inferred="true"}.
 * @param version 1 or 2
 */
function ontology(version) {
    const parent = ontologyParents(version);
    const lines = ["format-version: 1.2", `data-version: release-${version}`, "ontology: t", ""];
    for (let n = 1; n <= 60; n++) lines.push(...termLines(n, version, parent));
    writeFileSync(join(here, `ontology-v${version}.obo`), lines.join("\n"));
}

// ---------------------------------------------------------------- SKOS taxonomy

/**
 * skos-concepts.csv (500 concepts C-0001..C-0500, prefLabel_en, prefLabel_de empty on 37 rows,
 * every German label distinct) and skos-relations.csv (560 rows, from, to, kind broader /
 * related). Planted: the broader cycle C-0100 > C-0101 > C-0100; the orphans C-0498 and C-0499;
 * a second cluster C-0486..C-0497 (12 concepts) apart from the main tree; one broader row to
 * C-9999, which no concept row names.
 */
function skos() {
    const id = (n) => `C-${pad(n, 4)}`;
    table(
        "skos-concepts.csv",
        ["id", "prefLabel_en", "prefLabel_de"],
        Array.from({ length: 500 }, (_, i) => [
            id(i + 1),
            `concept ${i + 1}`,
            i % 13 === 5 && i < 481 ? "" : `Begriff ${i + 1}`,
        ]),
    );
    const rows = [];
    // the main tree: C-0002..C-0485 broader to (n >> 1)
    for (let n = 2; n <= 485; n++) rows.push([id(n), id(n === 100 ? 101 : Math.floor(n / 2)), "broader"]);
    // the cycle: C-0101 broader C-0100 (and C-0100 broader C-0101 above)
    rows.push([id(101), id(100), "broader"]);
    // the second cluster: C-0487..C-0497 broader to C-0486
    for (let n = 487; n <= 497; n++) rows.push([id(n), id(486), "broader"]);
    rows.push([id(485), "C-9999", "broader"], [id(500), id(250), "broader"]);
    const related = 560 - rows.length;
    for (let k = 0; k < related; k++) rows.push([id(3 + 7 * k), id(5 + 7 * k), "related"]);
    table("skos-relations.csv", ["from", "to", "kind"], rows);
}

// ---------------------------------------------------------------- Wikidata SELECT result

/**
 * wikidata-select.csv: a saved SPARQL SELECT result, 120 rows (item, itemLabel, linkTo, linkToLabel,
 * rgb, size, edgeLabel) over 85 distinct items Q1..Q85; each row is one link item > linkTo.
 */
function wikidata() {
    const rows = [];
    for (let i = 0; i < 120; i++) {
        const a = 1 + (i % 85);
        const b = 1 + ((i * 7 + 3) % 85);
        rows.push([
            `Q${a}`,
            `Item ${a}`,
            `Q${b === a ? (b % 85) + 1 : b}`,
            `Item ${b === a ? (b % 85) + 1 : b}`,
            ["1f77b4", "ff7f0e", "2ca02c"][a % 3],
            5 + (a % 20),
            ["influenced", "student of", "member of"][i % 3],
        ]);
    }
    table("wikidata-select.csv", ["item", "itemLabel", "linkTo", "linkToLabel", "rgb", "size", "edgeLabel"], rows);
}

// ---------------------------------------------------------------- biomedical knowledge graph

/**
 * One random kgx-edges.tsv row, never touching CHEBI:1, DOID:1 or GENE:1..GENE:3.
 * @param rand the seeded generator
 * @param predicated "true" for an imported predicted edge
 * @returns the row
 */
function kgxRow(rand, predicated) {
    const gene = () => `GENE:${4 + Math.floor(rand() * 1797)}`;
    const compound = () => `CHEBI:${2 + Math.floor(rand() * 299)}`;
    const disease = () => `DOID:${2 + Math.floor(rand() * 299)}`;
    const r = rand();
    if (r < 0.3) return [compound(), "binds", gene(), "infores:drugbank", predicated];
    if (r < 0.55) return [gene(), "associates", disease(), "infores:disgenet", predicated];
    if (r < 0.65) return [compound(), "treats", disease(), "infores:ctd", predicated];
    return [gene(), "interacts_with", gene(), "infores:string", predicated];
}

/**
 * kgx-nodes.tsv (2,400 rows: id, category, name; Compound 300, Gene 1,800, Disease 300, genes
 * categorized "biolink:Gene|biolink:Protein") and kgx-edges.tsv (9,000 rows: subject, predicate,
 * object, primary_knowledge_source, predicated). Planted: CHEBI:1 binds GENE:1, which associates
 * DOID:1 (the only path of length 2); CHEBI:1 binds GENE:2, which interacts with GENE:3, which
 * associates DOID:1 (one path of length 3); 3 subjects name no node; 5 edges repeat; 40
 * predicated=true rows.
 */
function kgx() {
    const rand = seeded(140);
    const nodes = [];
    for (let n = 1; n <= 300; n++) nodes.push([`CHEBI:${n}`, "biolink:ChemicalEntity", `compound ${n}`]);
    for (let n = 1; n <= 1800; n++) nodes.push([`GENE:${n}`, "biolink:Gene|biolink:Protein", `gene ${n}`]);
    for (let n = 1; n <= 300; n++) nodes.push([`DOID:${n}`, "biolink:Disease", `disease ${n}`]);
    table("kgx-nodes.tsv", ["id", "category", "name"], nodes, "\t");
    const rows = [
        ["CHEBI:1", "binds", "GENE:1", "infores:drugbank", "false"],
        ["GENE:1", "associates", "DOID:1", "infores:disgenet", "false"],
        ["CHEBI:1", "binds", "GENE:2", "infores:drugbank", "false"],
        ["GENE:2", "interacts_with", "GENE:3", "infores:string", "false"],
        ["GENE:3", "associates", "DOID:1", "infores:disgenet", "false"],
    ];
    // nothing else touches CHEBI:1, DOID:1 or GENE:1..GENE:3
    while (rows.length < 8992) rows.push(kgxRow(rand, rows.length < 45 ? "true" : "false"));
    rows.push(
        ["UNKNOWN:1", "binds", "GENE:10", "infores:drugbank", "false"],
        ["UNKNOWN:2", "binds", "GENE:11", "infores:drugbank", "false"],
        ["UNKNOWN:3", "associates", "DOID:10", "infores:disgenet", "false"],
    );
    for (let i = 0; i < 5; i++) rows.push([...rows[100 + i]]);
    table("kgx-edges.tsv", ["subject", "predicate", "object", "primary_knowledge_source", "predicated"], rows, "\t");
}

// ---------------------------------------------------------------- graph database servers (mock-neo4j.mjs answers from these)

/**
 * mock-neo4j-bank.json's nodes.
 * @returns the nodes
 */
function bankNodes() {
    const nodes = [];
    const acc = (n) => `ACC-${pad(n, 4)}`;
    for (let p = 1; p <= 15; p++)
        nodes.push({
            id: `P-${pad(p)}`,
            labels: ["Person"],
            properties: { name: p === 1 ? "Dana Reyes" : `Person ${pad(p)}`, kind: "Person" },
        });
    nodes.push({
        id: "ACC-HUB",
        labels: ["Account"],
        properties: { number: "HUB", kind: "Account", opened: "2015-01-01" },
    });
    for (let a = 1; a <= 569; a++)
        nodes.push({
            id: acc(a),
            labels: ["Account"],
            properties: { number: pad(a, 6), kind: "Account", opened: day("2016-01-01", a * 3) },
        });
    for (let c = 1; c <= 15; c++)
        nodes.push({
            id: `C-${pad(c)}`,
            labels: ["Company"],
            properties: { name: `Company ${pad(c)}`, kind: "Company" },
        });
    return nodes;
}

/**
 * mock-neo4j-bank.json: the server graph of the bank the database workflows load from. 15 Person
 * nodes P-01..P-15 (P-01 is Dana Reyes), 570 Account nodes (ACC-HUB and ACC-0001..ACC-0569;
 * number, opened), 15 Company nodes C-01..C-15; 1,180 relationships OWNS, DIRECTOR_OF and
 * TRANSFERRED (amount, date in 2024). Dana owns ACC-0001..ACC-0020 and directs C-01, whose other
 * directors are P-02..P-04. ACC-0001 has one TRANSFERRED to ACC-HUB, and ACC-HUB sends 519 more
 * (520 TRANSFERRED relationships in all). ACC-0002..ACC-0015 each send to one account outside Dana's
 * (ACC-0101..ACC-0114), and 16 transfers run among ACC-0003..ACC-0020, four pairs of them
 * parallel. So Dana's 2-hop neighborhood is 40 nodes and 55 relationships. neo4j-transfers.csv: 30
 * transfer rows (from, to, amount, date) among ACC-0001..ACC-0020, four pairs written twice.
 */
function neo4jBank() {
    const rand = seeded(142);
    const nodes = bankNodes();
    const rels = [];
    const acc = (n) => `ACC-${pad(n, 4)}`;
    const rel = (type, from, to, properties = {}) =>
        rels.push({ id: `R-${pad(rels.length + 1, 4)}`, type, from, to, properties });
    const transfer = (from, to) =>
        rel("TRANSFERRED", from, to, {
            amount: 100 * (1 + Math.floor(rand() * 200)),
            date: day("2024-01-01", Math.floor(rand() * 365)),
        });
    // Dana's neighborhood
    for (let a = 1; a <= 20; a++) rel("OWNS", "P-01", acc(a));
    rel("DIRECTOR_OF", "P-01", "C-01");
    for (let p = 2; p <= 4; p++) rel("DIRECTOR_OF", `P-${pad(p)}`, "C-01");
    transfer(acc(1), "ACC-HUB");
    for (let a = 2; a <= 15; a++) transfer(acc(a), acc(99 + a));
    const among = [
        [3, 4],
        [3, 4],
        [5, 6],
        [5, 6],
        [5, 6],
        [7, 8],
        [7, 8],
        [9, 10],
        [9, 10],
        [11, 12],
        [13, 14],
        [15, 16],
        [17, 18],
        [19, 20],
        [4, 9],
        [6, 12],
    ];
    for (const [x, y] of among) transfer(acc(x), acc(y));
    // everything else is three or more hops from Dana
    for (let a = 21; a <= 569; a++) rel("OWNS", `P-${pad(2 + (a % 14))}`, acc(a));
    for (let c = 2; c <= 15; c++) rel("DIRECTOR_OF", `P-${pad(2 + (c % 14))}`, `C-${pad(c)}`);
    for (let a = 50; a < 50 + 519; a++) transfer("ACC-HUB", acc(a));
    while (rels.length < 1180) {
        const x = 21 + Math.floor(rand() * 549);
        const y = 21 + Math.floor(rand() * 549);
        if (x !== y && !(x >= 100 && x <= 114) && !(y >= 100 && y <= 114)) transfer(acc(x), acc(y));
    }
    writeFileSync(join(here, "mock-neo4j-bank.json"), JSON.stringify({ nodes, relationships: rels }) + "\n");
}

/**
 * neo4j-transfers.csv: 30 transfer rows among Dana's drawn accounts, 4 pairs written twice.
 */
function neo4jTransfers() {
    const acc = (n) => `ACC-${pad(n, 4)}`;
    const pairs = [];
    for (let a = 1; a <= 13; a++) pairs.push([acc(a), acc(a + 1)], [acc(a + 1), acc(a + 7)]);
    const rows = pairs.map(([from, to], i) => [from, to, 250 * (i + 1), day("2024-02-01", i * 9)]);
    rows.push(
        [...rows[0].slice(0, 2), 900, "2024-05-02"],
        [...rows[3].slice(0, 2), 1200, "2024-05-09"],
        [...rows[6].slice(0, 2), 450, "2024-05-16"],
        [...rows[9].slice(0, 2), 700, "2024-05-23"],
    );
    table("neo4j-transfers.csv", ["from", "to", "amount", "date"], rows);
}

/**
 * mock-neo4j-lexical.json: a lexical graph made by an LLM extraction pipeline, 1,000 nodes: 20
 * Document, 200 Chunk (text) and 780 __Entity__ nodes labeled Person, Organization or Location, of
 * which 11 carry the off-schema label Persn (ENT-0002..ENT-0012; ENT-0001 is Person) and 5 the
 * label Thing. FROM_DOCUMENT runs Chunk to
 * Document, FROM_CHUNK __Entity__ to Chunk, WORKS_FOR and LOCATED_IN between entities. The
 * entity "Ada Novak" (ENT-0001) comes from the chunk CH-0001. mock-neo4j-lexical-resolved.json is
 * the same graph after entity resolution: ENT-0771..ENT-0779 merged away and ENT-0002..ENT-0005
 * renamed (9 removed, 4 changed, 991 nodes).
 */
function neo4jLexical() {
    const nodes = [];
    const rels = [];
    const rel = (type, from, to) => rels.push({ id: `L-${pad(rels.length + 1, 4)}`, type, from, to, properties: {} });
    for (let d = 1; d <= 20; d++)
        nodes.push({ id: `DOC-${pad(d, 3)}`, labels: ["Document"], properties: { name: `report-${pad(d, 3)}.pdf` } });
    for (let c = 1; c <= 200; c++) {
        nodes.push({
            id: `CH-${pad(c, 4)}`,
            labels: ["Chunk"],
            properties: { name: `chunk ${c}`, text: `Text of chunk ${c}, which names people and places.` },
        });
        rel("FROM_DOCUMENT", `CH-${pad(c, 4)}`, `DOC-${pad(1 + ((c - 1) % 20), 3)}`);
    }
    const labelOf = (e) => {
        if (e <= 12) return "Persn";
        if (e <= 17) return "Thing";
        return ["Person", "Organization", "Location"][e % 3];
    };
    for (let e = 1; e <= 780; e++) {
        const id = `ENT-${pad(e, 4)}`;
        const label = e === 1 ? "Person" : labelOf(e);
        nodes.push({
            id,
            labels: ["__Entity__", label],
            properties: { name: e === 1 ? "Ada Novak" : `entity ${e}`, label },
        });
        rel("FROM_CHUNK", id, `CH-${pad(1 + ((e - 1) % 200), 4)}`);
        if (e > 1 && e % 3 === 0) rel(e % 2 ? "WORKS_FOR" : "LOCATED_IN", id, `ENT-${pad(e - 1, 4)}`);
    }
    writeFileSync(join(here, "mock-neo4j-lexical.json"), JSON.stringify({ nodes, relationships: rels }) + "\n");
    const gone = new Set(Array.from({ length: 9 }, (_, i) => `ENT-${pad(771 + i, 4)}`));
    const resolved = {
        nodes: nodes
            .filter((n) => !gone.has(n.id))
            .map((n) =>
                ["ENT-0002", "ENT-0003", "ENT-0004", "ENT-0005"].includes(n.id)
                    ? { ...n, properties: { ...n.properties, name: `${n.properties.name} (resolved)` } }
                    : n,
            ),
        relationships: rels.filter((r) => !gone.has(r.from) && !gone.has(r.to)),
    };
    writeFileSync(join(here, "mock-neo4j-lexical-resolved.json"), JSON.stringify(resolved) + "\n");
}

// ---------------------------------------------------------------- triple stores (mock-sparql.mjs answers from these)

const EX = "http://example.org/";
const RDF_TYPE = "<http://www.w3.org/1999/02/22-rdf-syntax-ns#type>";
const RDFS_LABEL = "<http://www.w3.org/2000/01/rdf-schema#label>";
const RDFS_SUB = "<http://www.w3.org/2000/01/rdf-schema#subClassOf>";

/**
 * mock-sparql-resource.nt: the resource ex:Ada (rdfs:label "Ada Lovelace"@en and @de, type
 * ex:Person) with 60 neighbors over 4 predicates: ex:knows 25 (ex:P01..), ex:wrote 15 (ex:W01..),
 * ex:influenced 12 (ex:I01..), ex:memberOf 8 (ex:O01..), each neighbor with a label and a type.
 */
function sparqlResource() {
    const lines = [
        `<${EX}Ada> ${RDFS_LABEL} "Ada Lovelace"@en .`,
        `<${EX}Ada> ${RDFS_LABEL} "Ada Lovelace"@de .`,
        `<${EX}Ada> ${RDF_TYPE} <${EX}Person> .`,
    ];
    const groups = [
        ["knows", "P", 25, "Person"],
        ["wrote", "W", 15, "Work"],
        ["influenced", "I", 12, "Person"],
        ["memberOf", "O", 8, "Organization"],
    ];
    for (const [predicate, prefix, count, type] of groups)
        for (let n = 1; n <= count; n++) {
            const id = `<${EX}${prefix}${pad(n)}>`;
            lines.push(
                `<${EX}Ada> <${EX}${predicate}> ${id} .`,
                `${id} ${RDFS_LABEL} "${type} ${prefix}${pad(n)}" .`,
                `${id} ${RDF_TYPE} <${EX}${type}> .`,
            );
        }
    writeFileSync(join(here, "mock-sparql-resource.nt"), lines.join("\n") + "\n");
}

/**
 * mock-sparql-classes.nt: 6 classes in an rdfs:subClassOf hierarchy (Thing > Agent > Person,
 * Organization; Thing > Place > City) and 120 instances ex:i001..ex:i120 with rdf:type and 3
 * literal properties each. shacl-violations.csv: 45 SHACL results (focus_node, shape, path,
 * severity, class), one per instance ex:i001..ex:i045: 30 Violations on the shapes PersonShape
 * (ex:i001..ex:i018, class Person) and CityShape (ex:i019..ex:i030, class City), 10 Warnings and
 * 5 Infos on other shapes.
 */
function sparqlClasses() {
    const sub = [
        ["Agent", "Thing"],
        ["Person", "Agent"],
        ["Organization", "Agent"],
        ["Place", "Thing"],
        ["City", "Place"],
    ];
    const lines = sub.map(([a, b]) => `<${EX}${a}> ${RDFS_SUB} <${EX}${b}> .`);
    const classOf = (n) => {
        if (n <= 18) return "Person";
        if (n <= 30) return "City";
        return ["Organization", "Person", "City"][n % 3];
    };
    for (let n = 1; n <= 120; n++) {
        const id = `<${EX}i${pad(n, 3)}>`;
        lines.push(
            `${id} ${RDF_TYPE} <${EX}${classOf(n)}> .`,
            `${id} ${RDFS_LABEL} "instance ${n}" .`,
            `${id} <${EX}code> "C${pad(n, 3)}" .`,
            `${id} <${EX}rank> "${n}" .`,
        );
    }
    writeFileSync(join(here, "mock-sparql-classes.nt"), lines.join("\n") + "\n");
    const rows = [];
    for (let n = 1; n <= 45; n++) {
        const severity = ["Violation", "Warning", "Info"][(n > 30 ? 1 : 0) + (n > 40 ? 1 : 0)];
        const shape = n <= 30 ? ["PersonShape", "CityShape"][n > 18 ? 1 : 0] : ["LabelShape", "CodeShape"][n % 2];
        rows.push([`${EX}i${pad(n, 3)}`, shape, n <= 30 ? "ex:name" : "rdfs:label", severity, classOf(n)]);
    }
    table("shacl-violations.csv", ["focus_node", "shape", "path", "severity", "class"], rows);
}

const transactions = funds();
fundsBanks(transactions);
appMule();
ownership();
fiu();
claims();
providers();
graphrag();
llm();
kg();
memory();
ontology(1);
ontology(2);
skos();
wikidata();
kgx();
neo4jBank();
neo4jTransfers();
neo4jLexical();
sparqlResource();
sparqlClasses();
console.log(`wrote the data files in ${here}`);
