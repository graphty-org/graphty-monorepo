#!/usr/bin/env node
/**
 * Writes the data files of the case-law, court citation, tissue, public tender, DNA match, asset
 * tree, graph database, evidence network, kinase, git history, ROS graph, metabolite and weighted
 * Florentine workflow tests (flows/W2037.mjs to flows/W3114.mjs) beside this file, as their test
 * plans describe them (design/user-research/app-coverage/acceptance/workflow-plans/batch-16.json,
 * "data"). Every table is made from a fixed seed, so a rerun writes the same files. The projects
 * built from these tables are made by build-law-genealogy-evidence-projects.mjs.
 *
 *   node graphty/acceptance/workflows/fixtures/make-law-genealogy-evidence-files.mjs
 *
 * Names that differ from the plans: dna-matches.csv and dna-icw.csv already hold another test's
 * smaller match list, so the surname match list is dna-surname-matches.csv, dna-surname-icw.csv,
 * dna-surname-matches-vendor-b.csv and dna-surname-matches-v2.csv; the stand-in graph database is
 * mock-neo4j-acme.json (the plan's neo4j-acme/ folder). Small additions the plans leave open: the
 * DNA match list has a "name" for every match, the old git identities d7 and d8 are rows of
 * git-aliases.csv (alias, email, id), and ks-sites.csv and ks-scores.csv carry the "kind" column
 * (site, kinase) the kinase project's Kind role reads.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const write = (name, text) => writeFileSync(join(here, name), text.endsWith("\n") ? text : `${text}\n`);
const csv = (head, rows) => [head.join(","), ...rows.map((r) => r.join(","))].join("\n");
const pad = (n, w = 2) => String(n).padStart(w, "0");

/**
 * A seeded random number source (mulberry32), so each table is the same on every run.
 * @param seed the seed
 * @returns a function giving numbers in [0, 1)
 */
function random(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
    };
}

const round = (v, places = 2) => Number(v.toFixed(places));

/**
 * Pairs inside a group: a ring through every member (so the group is connected), then distinct
 * chords until there are `count` pairs.
 * @param ids the group's ids
 * @param count how many pairs
 * @param rnd the random source
 * @returns [[a, b], ...]
 */
function groupPairs(ids, count, rnd) {
    const seen = new Set();
    const out = [];
    const add = (a, b) => {
        const key = [a, b].sort().join(" ");
        if (a === b || seen.has(key)) return;
        seen.add(key);
        out.push([a, b]);
    };
    ids.forEach((id, i) => add(id, ids[(i + 1) % ids.length]));
    while (out.length < count) add(ids[Math.floor(rnd() * ids.length)], ids[Math.floor(rnd() * ids.length)]);
    return out;
}

// ---------------------------------------------------------------- case law on one provision

{
    const rnd = random(2037);
    const ids = Array.from({ length: 60 }, (_, i) => `D${pad(i + 1)}`);
    const start = Date.UTC(1990, 0, 1);
    const span = Date.UTC(2020, 11, 31) - start;
    write(
        "case-law-decisions.csv",
        csv(
            ["id", "date", "title"],
            ids.map((id, i) => [
                id,
                new Date(start + Math.round((span * i) / 59)).toISOString().slice(0, 10),
                `Decision ${id}`,
            ]),
        ),
    );
    // each cluster leans on one topic
    write(
        "case-law-topics.csv",
        csv(
            ["id", "topic_1", "topic_2", "topic_3"],
            ids.map((id, i) => {
                const lean = Math.min(Math.floor(i / 18), 2);
                return [id, ...[0, 1, 2].map((t) => round(t === lean ? 0.6 + rnd() * 0.4 : rnd() * 0.4))];
            }),
        ),
    );
    const rows = [];
    for (let c = 0; c < 3; c++) {
        const members = ids.slice(c * 18, c * 18 + 18);
        for (const [a, b] of groupPairs(members, 40, rnd)) {
            // the later decision cites the earlier one
            const [citing, cited] = a > b ? [a, b] : [b, a];
            rows.push([citing, cited, 1 + Math.floor(rnd() * 3)]);
        }
    }
    rows.push(["D25", "D10", 1], ["D45", "D30", 1], ["D50", "D05", 1]);
    write("case-law-citations.csv", csv(["citing", "cited", "count"], rows));
}

// ---------------------------------------------------------------- court-by-time citation map

{
    const rnd = random(2038);
    const courts = [
        ["Supreme Court", 1],
        ["Court of Appeal North", 2],
        ["Court of Appeal South", 2],
        ["High Court", 3],
    ];
    const decisions = Array.from({ length: 40 }, (_, i) => {
        const [court, level] = courts[i % 4];
        return [`C${pad(i + 1)}`, 2000 + Math.floor((i * 24) / 40), court, level, Math.floor(rnd() * 201)];
    });
    write("court-decisions.csv", csv(["id", "year", "court", "level", "citations"], decisions));
    const treatments = [
        ...new Array(50).fill("followed"),
        ...new Array(12).fill("distinguished"),
        ...new Array(8).fill("overruled"),
    ];
    const seen = new Set();
    const rows = [];
    while (rows.length < 70) {
        const a = 1 + Math.floor(rnd() * 40);
        const b = 1 + Math.floor(rnd() * 40);
        if (a <= b || seen.has(`${a} ${b}`)) continue;
        seen.add(`${a} ${b}`);
        const treatment = treatments[rows.length];
        rows.push([`C${pad(a)}`, `C${pad(b)}`, treatment, `C${pad(a)} ${treatment} C${pad(b)} on the main point`]);
    }
    write("court-citations.csv", csv(["from", "to", "treatment", "sentence"], rows));
}

// ---------------------------------------------------------------- cells over a tissue image

{
    const rnd = random(2066);
    const types = ["T cell", "B cell", "Macrophage", "Tumor", "Stromal"];
    write(
        "tissue-cells.csv",
        csv(
            ["id", "x", "y", "cell_type", "section", "marker_cd3"],
            Array.from({ length: 600 }, (_, i) => [
                `c${pad(i + 1, 3)}`,
                round(rnd() * 1000, 1),
                round(rnd() * 1000, 1),
                types[i % 5],
                i < 300 ? "S1" : "S2",
                round(rnd() * 10, 2),
            ]),
        ),
    );
}

// ---------------------------------------------------------------- public tenders

{
    const rnd = random(2072);
    const firm = (n) => `F${pad(n)}`;
    write(
        "tender-firms.csv",
        csv(
            ["id", "name", "prosecuted"],
            Array.from({ length: 40 }, (_, i) => [
                firm(i + 1),
                `Firm ${pad(i + 1)}`,
                [3, 4, 11, 12].includes(i + 1) ? "yes" : "no",
            ]),
        ),
    );
    const pick = (pool, k) => {
        const out = new Set();
        while (out.size < k) out.add(pool[Math.floor(rnd() * pool.length)]);
        return [...out];
    };
    const ringA = Array.from({ length: 10 }, (_, i) => firm(i + 1));
    const ringB = Array.from({ length: 9 }, (_, i) => firm(i + 11));
    const others = Array.from({ length: 20 }, (_, i) => firm(i + 21));
    const tenders = [];
    const date = (year) => `${year}-${pad(1 + Math.floor(rnd() * 12))}-${pad(1 + Math.floor(rnd() * 28))}`;
    for (let t = 1; t <= 30; t++) tenders.push([pick(ringA, 4), date(2019 + (t % 2))]);
    for (let t = 1; t <= 30; t++) tenders.push([pick(ringB, 4), date(2019 + (t % 2))]);
    // F20 is the only firm bidding with both rings, all of it in 2021
    for (let t = 1; t <= 3; t++) tenders.push([["F20", ...pick(ringA, 3)], date(2021)]);
    for (let t = 1; t <= 3; t++) tenders.push([["F20", ...pick(ringB, 3)], date(2021)]);
    for (let t = 1; t <= 14; t++) tenders.push([pick(others, t <= 8 ? 3 : 2), date(2022)]);
    // three bids name firms that are not in the firm list
    tenders[66][0][1] = "F97";
    tenders[67][0][1] = "F98";
    tenders[68][0][1] = "F99";
    const rows = [];
    tenders.forEach(([bidders, when], t) => {
        const reserve = 10_000 + Math.floor(rnd() * 90_000);
        const winner = Math.floor(rnd() * bidders.length);
        bidders.forEach((bidder, b) =>
            rows.push([
                `T${pad(t + 1, 3)}`,
                `Buyer ${1 + (t % 6)}`,
                `P${1 + (t % 3)}`,
                reserve,
                when,
                bidder,
                Math.round(reserve * (0.85 + rnd() * 0.2)),
                b === winner ? "yes" : "no",
            ]),
        );
    });
    for (const at of [5, 61, 130, 200, 260]) rows[at][6] = "n/a";
    write(
        "tender-bids.csv",
        csv(["tender", "buyer", "product_code", "reserve_price", "date", "bidder", "bid_price", "winner"], rows),
    );
    write(
        "tender-ownership.csv",
        csv(
            ["firm", "owner"],
            [
                ["F01", "O1"],
                ["F02", "O1"],
                ["F03", "O1"],
                ["F05", "O2"],
                ["F06", "O2"],
                ["F11", "O3"],
                ["F12", "O3"],
                ["F13", "O3"],
                ["F15", "O4"],
                ["F16", "O4"],
            ],
        ),
    );
}

// ---------------------------------------------------------------- DNA matches by surname

{
    const rnd = random(2096);
    const surnames = ["Kowal", "Brennan", "Duarte", "Lind"];
    const places = ["Krakow", "Cork", "Porto", "Uppsala"];
    const given = [
        "Anna",
        "Piotr",
        "Mary",
        "John",
        "Ines",
        "Rui",
        "Karin",
        "Lars",
        "Eva",
        "Tomas",
        "Rosa",
        "Sean",
        "Maja",
    ];
    const cm = () => 20 + Math.floor(rnd() * 381);
    const matches = [["T00", "Tester", "", "", ""]];
    for (let i = 1; i <= 60; i++) {
        const id = `M${pad(i)}`;
        if (i <= 52) {
            const c = Math.floor((i - 1) / 13);
            matches.push([id, `${given[(i - 1) % 13]} ${surnames[c]}`, surnames[c], places[c], cm()]);
        } else if (i === 53) matches.push([id, "Alex Mystery", "Mystery", "Unknown", cm()]);
        else if (i <= 57) matches.push([id, `Other ${i}`, "Other", "Elsewhere", cm()]);
        else matches.push([id, `Close ${i}`, "Kowal", "Krakow", 1300 + Math.floor(rnd() * 600)]);
    }
    const head = ["id", "name", "surname", "place", "shared_cM"];
    write("dna-surname-matches.csv", csv(head, matches));
    const icw = [];
    for (let c = 0; c < 4; c++)
        icw.push(
            ...groupPairs(
                Array.from({ length: 13 }, (_, i) => `M${pad(c * 13 + i + 1)}`),
                30,
                rnd,
            ),
        );
    for (const m of ["M27", "M28", "M29", "M30", "M40", "M41", "M42", "M43"]) icw.push(["M53", m]);
    icw.push(["M54", "M55"], ["M56", "M57"], ["M58", "M01"], ["M59", "M14"], ["M60", "M27"]);
    for (let i = 1; i <= 60; i++) icw.push(["T00", `M${pad(i)}`]);
    icw.push(["M99", "M05"], ["M12", "M99"]);
    write("dna-surname-icw.csv", csv(["matchid", "icwid"], icw));
    // vendor B: 30 matches, the first 10 the same people as vendor A's M01, M05, M09, ...
    const vendorB = Array.from({ length: 30 }, (_, i) => {
        if (i < 10) {
            const a = matches[1 + i * 5];
            return [`B${pad(i + 1)}`, a[1], a[2], a[4]];
        }
        return [`B${pad(i + 1)}`, `Vendor B match ${i + 1}`, "Other", cm()];
    });
    write("dna-surname-matches-vendor-b.csv", csv(["id", "name", "surname", "shared_cM"], vendorB));
    // vendor A's next download: no tester row, M57 gone, M61-M63 new
    const next = matches.slice(1).filter((m) => m[0] !== "M57");
    next.push(
        ["M61", "Nina Kowal", "Kowal", "Krakow", cm()],
        ["M62", "Owen Brennan", "Brennan", "Cork", cm()],
        ["M63", "Paula Duarte", "Duarte", "Porto", cm()],
    );
    write("dna-surname-matches-v2.csv", csv(head, next));
}

// ---------------------------------------------------------------- an endogamous match list

{
    const rnd = random(2098);
    const ids = Array.from({ length: 80 }, (_, i) => `E${pad(i + 1)}`);
    const cm = Object.fromEntries(ids.map((id) => [id, 20 + Math.floor(rnd() * 181)]));
    write("dna-endogamy-matches.csv", csv(["id", "shared_cM"], [["T00", ""], ...ids.map((id) => [id, cm[id]])]));
    const rows = [];
    for (let i = 0; i < ids.length; i++)
        for (let j = i + 1; j < ids.length; j++)
            if (rnd() < 0.5) rows.push([ids[i], ids[j], 5 + Math.floor(rnd() * 56)]);
    for (const id of ids) rows.push(["T00", id, cm[id]]);
    write("dna-endogamy-icw.csv", csv(["matchid", "icwid", "pair_cM"], rows));
}

// ---------------------------------------------------------------- a vendor autocluster report

{
    const rnd = random(2099);
    const member = (n) => `A${pad(n)}`;
    const members = Array.from({ length: 40 }, (_, i) => [
        member(i + 1),
        `Match ${pad(i + 1)}`,
        1 + Math.floor(i / 8),
        20 + Math.floor(rnd() * 200),
    ]);
    const head = ["id", "name", "cluster", "shared_cM"];
    write("autocluster-members.csv", csv(head, members));
    const pairs = [];
    for (let c = 0; c < 5; c++)
        for (const [a, b] of groupPairs(
            Array.from({ length: 8 }, (_, i) => member(c * 8 + i + 1)),
            28,
            rnd,
        ))
            pairs.push([a, b, 20 + Math.floor(rnd() * 60)]);
    // A41, in the next run only, shares matches with cluster 2 (A09-A16)
    for (const b of ["A09", "A10", "A11", "A12"]) pairs.push(["A41", b, 25 + Math.floor(rnd() * 30)]);
    write("autocluster-pairs.csv", csv(["source", "target", "weight"], pairs));
    write(
        "autocluster-members-run2.csv",
        csv(head, [...members.filter((m) => m[2] !== 5), ["A41", "Match 41", 2, 88]]),
    );
}

// ---------------------------------------------------------------- asset correlation trees

{
    const windows = [
        // A01 is the hub of the first window
        [
            "2020-01-01",
            [
                "A01-A02",
                "A01-A03",
                "A01-A04",
                "A01-A05",
                "A01-A06",
                "A01-A07",
                "A07-A08",
                "A08-A09",
                "A09-A10",
                "A10-A11",
                "A11-A12",
            ],
        ],
        [
            "2020-07-01",
            [
                "A09-A01",
                "A09-A02",
                "A09-A03",
                "A09-A04",
                "A04-A05",
                "A05-A06",
                "A06-A07",
                "A07-A08",
                "A08-A10",
                "A10-A11",
                "A11-A12",
            ],
        ],
        // A05 is the center of a star in the third
        [
            "2021-01-01",
            [
                "A05-A01",
                "A05-A02",
                "A05-A03",
                "A05-A04",
                "A05-A06",
                "A05-A07",
                "A05-A08",
                "A05-A09",
                "A05-A10",
                "A05-A11",
                "A05-A12",
            ],
        ],
    ];
    const rnd = random(3006);
    const rows = windows.flatMap(([start, edges]) =>
        edges.map((pair) => [...pair.split("-"), round(0.2 + rnd() * 1.2, 3), start]),
    );
    write("asset-tree-edges.csv", csv(["from", "to", "distance", "window_start"], rows));
    const sectors = [
        ["Tech", "Software"],
        ["Energy", "Oil and gas"],
        ["Finance", "Banking"],
    ];
    write(
        "asset-sectors.csv",
        csv(
            ["asset", "sector", "industry"],
            Array.from({ length: 12 }, (_, i) => [`A${pad(i + 1)}`, ...sectors[i % 3]]),
        ),
    );
}

// ---------------------------------------------------------------- a graph database of companies

{
    const nodes = [{ id: "C-ACME", labels: ["Company"], properties: { name: "Acme Holdings", kind: "Company" } }];
    const relationships = [];
    let r = 0;
    const rel = (type, from, to) => relationships.push({ id: `R-${pad(++r, 3)}`, type, from, to, properties: {} });
    // the 24 others the search returns: 12 people and 12 companies
    for (let i = 1; i <= 12; i++)
        nodes.push({ id: `P-${pad(i)}`, labels: ["Person"], properties: { name: `Person ${pad(i)}`, kind: "Person" } });
    for (let i = 1; i <= 12; i++)
        nodes.push({
            id: `C-${pad(i)}`,
            labels: ["Company"],
            properties: { name: `Company ${pad(i)}`, kind: "Company" },
        });
    // Acme's 40 neighbors on the server: 5 of the drawn companies and 35 subsidiaries
    for (let i = 1; i <= 35; i++)
        nodes.push({
            id: `S-${pad(i)}`,
            labels: ["Company"],
            properties: { name: `Subsidiary ${pad(i)}`, kind: "Company" },
        });
    for (let i = 1; i <= 5; i++) rel("OWNS", "C-ACME", `C-${pad(i)}`);
    for (let i = 1; i <= 35; i++) rel("OWNS", "C-ACME", `S-${pad(i)}`);
    // the search's other 25 relationships: each person directs a company, and 13 more
    for (let i = 1; i <= 12; i++) rel("DIRECTS", `P-${pad(i)}`, `C-${pad(i)}`);
    for (let i = 1; i <= 12; i++) rel("KNOWS", `P-${pad(i)}`, `P-${pad((i % 12) + 1)}`);
    rel("SUPPLIES", "C-06", "C-07");
    write("mock-neo4j-acme.json", JSON.stringify({ nodes, relationships }));
}

// ---------------------------------------------------------------- evidence networks

{
    write(
        "nma-treatments.csv",
        csv(
            ["id", "name", "participants"],
            [
                ["P", "Placebo", 2400],
                ["A", "Drug A", 1500],
                ["B", "Drug B", 1100],
                ["C", "Drug C", 900],
                ["D", "Drug D", 700],
                ["E", "Drug E", 500],
                ["F", "Drug F", 400],
                ["G", "Drug G", 200],
            ],
        ),
    );
    const studies = {
        S01: "PA",
        S02: "PB",
        S03: "PAB",
        S04: "PC",
        S05: "AC",
        S06: "PD",
        S07: "BD",
        S08: "CE",
        S09: "DEF",
        S10: "PF",
        S11: "FG",
        S12: "PA",
        S13: "EG",
        S14: "BC",
    };
    const arms = Object.entries(studies).flatMap(([study, ts], s) =>
        [...ts].map((t, i) => [study, t, 40 + ((s * 7 + i * 13) % 60)]),
    );
    write("nma-arms.csv", csv(["study", "treatment", "n"], arms));
    const comparisons = [
        ["P", "A", 4, 0.62],
        ["P", "B", 3, 0.45],
        ["A", "B", 2, 0.03],
        ["P", "C", 2, 0.71],
        ["B", "C", 1, 0.08],
        ["A", "C", 2, 0.01],
        ["A", "D", 1, 0.33],
        ["C", "D", 3, 0.9],
        ["D", "E", 1, 0.27],
        ["P", "E", 2, 0.55],
    ];
    write("nma-comparisons.csv", csv(["from", "to", "studies", "inconsistency_p"], comparisons));
    // two studies per comparison; they disagree on the first four
    const grades = ["low", "some", "high"];
    const rob = comparisons.flatMap(([from, to], i) => {
        const a = i < 4 ? i % 2 : i % 3;
        const b = i < 4 ? a + 1 : a;
        return [
            [`R${pad(i * 2 + 1)}`, from, to, grades[a], a + 1],
            [`R${pad(i * 2 + 2)}`, from, to, grades[b], b + 1],
        ];
    });
    write("nma-rob.csv", csv(["study", "from", "to", "grade", "grade_rank"], rob));
    write(
        "nma-positions.csv",
        csv(
            ["id", "x", "y", "participants"],
            [
                ["P", 0, 0, 2400],
                ["A", 100, 0, 1500],
                ["B", 50, 87, 1100],
                ["C", -50, 87, 900],
                ["D", -100, 0, 700],
                ["E", -50, -87, 500],
            ],
        ),
    );
    const outcomeA = comparisons.map(([from, to, studiesCount]) => [from, to, studiesCount]);
    write("nma-outcome-a.csv", csv(["from", "to", "studies"], outcomeA));
    write(
        "nma-outcome-b.csv",
        csv(
            ["from", "to", "studies"],
            outcomeA.filter(([from, to]) => `${from}${to}` !== "AD"),
        ),
    );
    write(
        "nma-trials.csv",
        csv(
            ["trial", "from", "to", "population", "included"],
            [
                ["T01", "P", "A", "adults", "yes"],
                ["T02", "P", "B", "adults", "yes"],
                ["T03", "A", "B", "adults", "yes"],
                ["T04", "P", "C", "adults", "yes"],
                ["T05", "B", "D", "adults", "yes"],
                ["T06", "C", "E", "adults", "yes"],
                ["T07", "D", "E", "adults", "yes"],
                ["T08", "P", "D", "adults", "yes"],
                ["T09", "E", "G", "adults", "yes"],
                ["T10", "G", "C", "children", "yes"],
                ["T11", "P", "A", "children", "yes"],
                ["T12", "B", "C", "children", "yes"],
            ],
        ),
    );
}

// ---------------------------------------------------------------- kinases and phosphosites

{
    const rnd = random(3066);
    const site = (n) => `S${pad(n)}`;
    write(
        "ks-sites.csv",
        csv(
            ["site", "protein", "log2fc", "p", "kind"],
            Array.from({ length: 45 }, (_, i) => [
                site(i + 1),
                `PROT${1 + Math.floor(i / 3)}`,
                round(-3 + rnd() * 6),
                round(0.001 + rnd() * 0.2, 3),
                "site",
            ]),
        ),
    );
    const links = [];
    const own = { K1: [1, 7], K2: [7, 14], K3: [15, 20], K4: [21, 27], K5: [28, 34], K6: [35, 40] };
    for (const [k, [a, b]] of Object.entries(own)) for (let s = a; s <= b; s++) links.push([k, site(s)]);
    for (let s = 28; s <= 33; s++) links.push(["K4", site(s)]);
    for (let s = 35; s <= 38; s++) links.push(["K5", site(s)]);
    for (let s = 21; s <= 24; s++) links.push(["K6", site(s)]);
    write("ks-links.csv", csv(["kinase", "site"], links));
    write(
        "ks-scores.csv",
        csv(
            ["kinase", "z", "fdr", "kind"],
            [
                ["K1", 3.1, 0.004, "kinase"],
                ["K2", -2.6, 0.012, "kinase"],
                ["K3", 2.2, 0.041, "kinase"],
                ["K4", 0.8, 0.31, "kinase"],
                ["K5", -0.5, 0.52, "kinase"],
                ["K6", 0.2, 0.77, "kinase"],
            ],
        ),
    );
}

// ---------------------------------------------------------------- git history

{
    const rnd = random(3078);
    write(
        "git-developers.csv",
        csv(
            ["id", "name", "email", "team", "left", "organization"],
            [
                ["d1", "Ada", "ada@example.org", "Platform", "no", "Acme"],
                ["d2", "Ben", "ben@example.org", "Platform", "no", "Acme"],
                ["d3", "Cho", "cho@example.org", "Apps", "no", "Acme"],
                ["d4", "Dev", "dev@example.org", "Apps", "no", "Contoso"],
                ["d5", "Eli", "eli@example.org", "Platform", "yes", "Contoso"],
                ["d6", "Fay", "fay@example.org", "Apps", "no", "Contoso"],
            ],
        ),
    );
    write(
        "git-aliases.csv",
        csv(
            ["alias", "email", "id"],
            [
                ["d7", "ada@old.example.org", "d1"],
                ["d8", "ben@old.example.org", "d2"],
            ],
        ),
    );
    // f15-f18 are changed only by d5; every other file by at least two people
    const pairs = new Set();
    const rows = [];
    const add = (dev, file) => {
        if (pairs.has(`${dev} ${file}`)) return;
        pairs.add(`${dev} ${file}`);
        const year = 2023 + (rows.length % 2);
        rows.push([
            dev,
            file,
            1 + Math.floor(rnd() * 30),
            `${year}-${pad(1 + Math.floor(rnd() * 12))}-${pad(1 + Math.floor(rnd() * 28))}`,
        ]);
    };
    for (const f of [15, 16, 17, 18]) add("d5", `f${pad(f)}`);
    const shared = Array.from({ length: 20 }, (_, i) => `f${pad(i + 1)}`).filter(
        (f) => !["f15", "f16", "f17", "f18"].includes(f),
    );
    const devs = ["d1", "d2", "d3", "d4", "d5", "d6", "d7", "d8"];
    shared.forEach((f, i) => {
        add(devs[i % 8], f);
        add(devs[(i + 3) % 8], f);
    });
    while (rows.length < 60) add(devs[Math.floor(rnd() * 8)], shared[Math.floor(rnd() * shared.length)]);
    write("git-changes.csv", csv(["developer", "file", "changes", "date"], rows));
    const commits = {
        c01: ["f02", "f07", "f01"],
        c02: ["f02", "f07", "f03"],
        c03: ["f02", "f07"],
        c04: ["f02", "f07", "f01"],
        c05: ["f02", "f07", "f05"],
        c06: ["f02", "f07", "f01"],
        c07: ["f03", "f04", "f05"],
        c08: ["f03", "f04"],
        c09: ["f03", "f04", "f06"],
        c10: ["f08", "f09"],
        c11: ["f08", "f09", "f10"],
        c12: ["f08", "f09"],
        c13: ["f06", "f10"],
        c14: ["f05", "f06", "f04"],
        c15: ["f01", "f10", "f09"],
    };
    write(
        "git-commits.csv",
        csv(
            ["commit", "file", "date", "ticket"],
            Object.entries(commits).flatMap(([c, files], i) =>
                files.map((f) => [c, f, `2024-${pad(1 + Math.floor(i * 0.8))}-${pad(1 + i)}`, `T-${100 + i}`]),
            ),
        ),
    );
    const component = { f01: "core", f02: "core", f03: "core", f04: "core", f05: "ui", f06: "ui", f07: "ui" };
    write(
        "git-files.csv",
        csv(
            ["file", "component"],
            Array.from({ length: 10 }, (_, i) => `f${pad(i + 1)}`).map((f) => [f, component[f] ?? "data"]),
        ),
    );
}

// ---------------------------------------------------------------- a ROS graph, as rqt_graph saves it

{
    const nodes = [
        "/camera",
        "/detector",
        "/planner",
        "/controller",
        "/rosout",
        "/nav/amcl",
        "/nav/map_server",
        "/param_server",
    ];
    const topics = [
        "/image_raw",
        "/detections",
        "/plan",
        "/cmd_vel",
        "/cmd_vel_raw",
        "/scan",
        "/map",
        "/amcl_pose",
        "/rosout_agg",
        "/parameter_events",
    ];
    const ns = (name) => (name.startsWith("/nav/") ? "/nav" : "/");
    const wires = [
        ["/camera", "/image_raw"],
        ["/image_raw", "/detector"],
        ["/detector", "/detections"],
        ["/detections", "/planner"],
        ["/nav/map_server", "/map"],
        ["/map", "/nav/amcl"],
        ["/map", "/planner"],
        ["/nav/amcl", "/amcl_pose"],
        ["/amcl_pose", "/planner"],
        ["/planner", "/plan"],
        ["/plan", "/controller"],
        ["/planner", "/cmd_vel"],
        ["/cmd_vel", "/controller"],
        ["/controller", "/cmd_vel_raw"],
        ["/scan", "/detector"],
        ["/camera", "/rosout_agg"],
        ["/detector", "/rosout_agg"],
        ["/rosout_agg", "/rosout"],
        ["/param_server", "/parameter_events"],
        ["/parameter_events", "/planner"],
        ["/parameter_events", "/controller"],
    ];
    write(
        "rosgraph.dot",
        [
            "digraph rosgraph {",
            ...nodes.map((n) => `  "${n}" [type="node", namespace="${ns(n)}"];`),
            ...topics.map((t) => `  "${t}" [type="topic", namespace="/"];`),
            ...wires.map(([a, b]) => `  "${a}" -> "${b}";`),
            "}",
        ].join("\n"),
    );
}

// ---------------------------------------------------------------- metabolites, genes and diseases

{
    const rnd = random(3102);
    const id = (n) => `n${pad(n)}`;
    const nodes = [];
    const kindOf = (i) => (i % 3 === 0 ? "disease" : "gene");
    for (let i = 1; i <= 60; i++) {
        let kind;
        let pathway;
        if (i <= 6) {
            kind = "metabolite";
            pathway = i <= 3 ? "TCA cycle" : "Urea cycle";
        } else if (i <= 18) {
            kind = kindOf(i);
            pathway = i <= 16 ? "TCA cycle" : "Glycolysis";
        } else if (i <= 28) {
            kind = kindOf(i);
            pathway = i <= 26 ? "Urea cycle" : "Fatty acid oxidation";
        } else {
            kind = ["metabolite", "gene", "disease"][i % 3];
            pathway = ["Glycolysis", "Fatty acid oxidation", "Urea cycle", "TCA cycle"][i % 4];
        }
        nodes.push([id(i), `${kind} ${i}`, kind, round(-3 + rnd() * 6), i <= 6 ? "yes" : "no", pathway]);
    }
    write("metab-nodes.csv", csv(["id", "name", "kind", "fold_change", "seed", "pathway"], nodes));
    const seen = new Set();
    const edges = [];
    const add = (a, b) => {
        const key = [a, b].sort().join(" ");
        if (a === b || seen.has(key)) return false;
        seen.add(key);
        edges.push([id(a), id(b)]);
        return true;
    };
    // the TCA subnetwork: seeds 1-3 and their neighbors 7-18 (15 nodes); the urea one: seeds 4-6
    // and neighbors 19-28 (13 nodes); n18 (a disease) hangs off n07 and is reached from seed n01
    for (let s = 1; s <= 3; s++) for (let k = 0; k < 4; k++) add(s, 7 + (s - 1) * 4 + k);
    add(1, 18);
    for (let s = 4; s <= 6; s++) for (let k = 0; k < 4; k++) add(s, 19 + (((s - 4) * 4 + k) % 10));
    add(1, 2);
    add(4, 5);
    for (let k = 0; k < 6; k++) add(7 + k, 8 + k);
    for (let k = 0; k < 6; k++) add(19 + k, 20 + k);
    // the rest: background genes and diseases, and links from the subnetworks' outer nodes to it
    while (edges.length < 70) add(7 + Math.floor(rnd() * 22), 29 + Math.floor(rnd() * 32));
    while (edges.length < 90) add(29 + Math.floor(rnd() * 32), 29 + Math.floor(rnd() * 32));
    write("metab-edges.csv", csv(["from", "to"], edges));
}

// ---------------------------------------------------------------- a partial correlation network

{
    const rnd = random(3103);
    const id = (n) => `m${pad(n)}`;
    write(
        "dspc-nodes.csv",
        csv(
            ["id", "name", "class"],
            Array.from({ length: 20 }, (_, i) => {
                const n = i + 1;
                const klass = n <= 10 ? "amino acid" : ["lipid", "sugar"][n % 2];
                return [id(n), `Metabolite ${n}`, klass];
            }),
        ),
    );
    const sign = () => (rnd() < 0.5 ? -1 : 1);
    const strong = () => round(sign() * (0.3 + rnd() * 0.5));
    const weak = () => round(sign() * rnd() * 0.15);
    const sig = () => round(0.001 + rnd() * 0.04, 3);
    const loose = () => round(0.06 + rnd() * 0.44, 3);
    const rows = [];
    // significant and strong: a tree over m01-m11 and 4 chords (the largest component, 11 nodes)
    for (let n = 2; n <= 11; n++) rows.push([id(n), id(1 + Math.floor(rnd() * (n - 1))), strong(), sig()]);
    rows.push(
        [id(2), id(5), strong(), sig()],
        [id(3), id(8), strong(), sig()],
        [id(4), id(9), strong(), sig()],
        [id(6), id(10), strong(), sig()],
        // significant and strong: small groups among m12-m20
        [id(12), id(13), strong(), sig()],
        [id(13), id(14), strong(), sig()],
        [id(15), id(16), strong(), sig()],
        [id(17), id(18), strong(), sig()],
        [id(19), id(20), strong(), sig()],
        // significant but weak: 6 edges the |coef| card hides, some joining the groups
        [id(11), id(12), weak(), sig()],
        [id(14), id(15), weak(), sig()],
        [id(16), id(17), weak(), sig()],
        [id(18), id(19), weak(), sig()],
        [id(1), id(20), weak(), sig()],
        [id(5), id(13), weak(), sig()],
    );
    // not significant: 15 edges
    for (let k = 0; k < 15; k++) rows.push([id(1 + k), id(20 - (k % 6)), strong(), loose()]);
    write("dspc-edges.csv", csv(["from", "to", "coef", "p"], rows));
}

// ---------------------------------------------------------------- weighted Florentine families

{
    const gml = readFileSync(join(here, "../../../../design/ui/studio/tool/files/florentine.gml"), "utf8");
    // node 1 is Medici and node 4 Strozzi
    const out = gml.replaceAll(/( {2}edge \[\n {4}source (\d+)\n {4}target (\d+)\n)/g, (all, _, s, t) => {
        const ends = new Set([Number(s), Number(t)]);
        let weight = 1;
        if (ends.has(1)) weight = 3;
        else if (ends.has(4)) weight = 2;
        return `${all}    weight ${weight}\n`;
    });
    write("florentine-weighted.gml", out);
}
