import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import { previousFindings, resolveFindings, summarize } from "../src/stats.pure.ts";
import type { LintEvent, Resolution } from "../src/stats.pure.ts";
import type { FileRecord, Finding, Index, SymbolRecord, Tag, TopicSlug } from "../src/types.ts";
import { eventLogPath, makeRepo, memod, readEvents, write } from "./support.ts";

const topic = (s: string) => s as TopicSlug;
const owner = (t: string) => `/**\n * owns: [[${t}]]\n */\n`;

// ---------- pure: previousFindings ----------

const finding = (rule: Finding["rule"], file: string, symbol?: string, topicName?: string): Finding => ({
  rule,
  file,
  line: 1,
  message: "m",
  ...(symbol === undefined ? {} : { symbol }),
  ...(topicName === undefined ? {} : { topic: topic(topicName) }),
});

function event(parts: Partial<LintEvent>): LintEvent {
  return {
    at: "2026-11-09T10:00:00.000Z",
    memodVersion: "0.2.0",
    worktree: "w1",
    scope: [],
    wholeRepo: true,
    durationMs: 100,
    findings: [],
    resolved: [],
    exports: 0,
    tagged: 0,
    ...parts,
  };
}

describe("previousFindings", () => {
  const dupA = finding("duplicate-owner", "src/a.ts", "a", "x-t-one");
  const dupB = finding("duplicate-owner", "src/b.ts", "b", "x-t-one");

  it("post: for each file in scope, the findings of the latest event whose scope held that file", () => {
    const events = [
      event({ at: "2026-11-09T10:00:00.000Z", scope: ["src/a.ts", "src/b.ts"], findings: [dupA, dupB] }),
      event({ at: "2026-11-09T11:00:00.000Z", scope: ["src/a.ts"], wholeRepo: false, findings: [] }),
    ];
    // a was re-checked later and was clean; b was last checked in the first event.
    assert.deepEqual(previousFindings(events, ["src/a.ts", "src/b.ts"], "w1", false), [dupB]);
  });

  it("post: files no event checked contribute nothing", () => {
    const events = [event({ scope: ["src/a.ts"], findings: [dupA] })];
    assert.deepEqual(previousFindings(events, ["src/never-checked.ts"], "w1", false), []);
    assert.deepEqual(previousFindings([], ["src/a.ts"], "w1", false), []);
  });

  it("post: findings of files outside the requested scope are not returned", () => {
    const events = [event({ scope: ["src/a.ts", "src/b.ts"], findings: [dupA, dupB] })];
    assert.deepEqual(previousFindings(events, ["src/b.ts"], "w1", false), [dupB]);
  });
});

// ---------- pure: resolveFindings ----------

function symbolRecord(file: string, name: string, tags: Tag[]): SymbolRecord {
  return { id: `${file}#${name}`, file, symbol: name, line: 1, exported: true, tags };
}
const owns = (t: string): Tag => ({ kind: "owns", topic: topic(t) });
const fileRecord = (file: string, imports: string[] = []): FileRecord => ({
  file,
  header: undefined,
  imports: imports.map((specifier, i) => ({ specifier, line: i + 1, typeOnly: false })),
});
const indexOf = (files: FileRecord[], symbols: SymbolRecord[]): Index => ({ files, symbols, problems: [] });
const outcomes = (rs: readonly Resolution[]) => rs.map((r) => `${r.file}#${r.symbol}:${r.outcome}`).sort();

describe("resolveFindings", () => {
  const dupA = finding("duplicate-owner", "src/a.ts", "a", "x-t-one");
  const dupB = finding("duplicate-owner", "src/b.ts", "b", "x-t-one");

  it("post: findings still present in current are not resolved", () => {
    const index = indexOf([fileRecord("src/a.ts"), fileRecord("src/b.ts")], [symbolRecord("src/a.ts", "a", [owns("x-t-one")]), symbolRecord("src/b.ts", "b", [owns("x-t-one")])]);
    assert.deepEqual(resolveFindings([dupA, dupB], [dupA, dupB], index), []);
    assert.deepEqual(outcomes(resolveFindings([dupA, dupB], [dupB], index)), ["src/a.ts#a:fixed"]);
  });

  it("post: a resolution carries the rule, file, symbol and topic of the finding it resolves", () => {
    const index = indexOf([fileRecord("src/a.ts")], []);
    const [r] = resolveFindings([dupA], [], index);
    assert.equal(r?.rule, "duplicate-owner");
    assert.equal(r?.file, "src/a.ts");
    assert.equal(r?.symbol, "a");
    assert.equal(r?.topic, "x-t-one");
  });

  it("post: duplicate-owner outcome is removed when the symbol is gone", () => {
    const index = indexOf([fileRecord("src/b.ts")], [symbolRecord("src/b.ts", "other", [owns("x-t-two")])]);
    assert.deepEqual(outcomes(resolveFindings([dupB], [], index)), ["src/b.ts#b:removed"]);
  });

  it("post: duplicate-owner outcome is renamed when the symbol no longer owns the topic", () => {
    const index = indexOf([fileRecord("src/b.ts")], [symbolRecord("src/b.ts", "b", [owns("x-t-two")])]);
    assert.deepEqual(outcomes(resolveFindings([dupB], [], index)), ["src/b.ts#b:renamed"]);
  });

  it("post: duplicate-owner outcome is renamed when the symbol lost its owns tag entirely", () => {
    const index = indexOf([fileRecord("src/b.ts")], [symbolRecord("src/b.ts", "b", [])]);
    assert.deepEqual(outcomes(resolveFindings([dupB], [], index)), ["src/b.ts#b:renamed"]);
  });

  it("post: duplicate-owner outcome is reused when its file now imports a file that owns the topic", () => {
    const index = indexOf(
      [fileRecord("src/a.ts"), fileRecord("src/b.ts", ["./a.ts"])],
      [symbolRecord("src/a.ts", "a", [owns("x-t-one")]), symbolRecord("src/b.ts", "b", [owns("x-t-one")])],
    );
    assert.deepEqual(outcomes(resolveFindings([dupB], [], index)), ["src/b.ts#b:reused"]);
  });

  it("post: duplicate-owner outcome is fixed when the symbol still owns the topic and imports no owner", () => {
    const index = indexOf([fileRecord("src/a.ts"), fileRecord("src/b.ts")], [symbolRecord("src/b.ts", "b", [owns("x-t-one")])]);
    assert.deepEqual(outcomes(resolveFindings([dupB], [], index)), ["src/b.ts#b:fixed"]);
  });

  it("post: untagged-export outcome is removed when the symbol is gone", () => {
    const f = finding("untagged-export", "src/c.ts", "c");
    const index = indexOf([fileRecord("src/c.ts")], []);
    assert.deepEqual(outcomes(resolveFindings([f], [], index)), ["src/c.ts#c:removed"]);
  });

  it("post: untagged-export outcome is tagged when the symbol now owns a topic", () => {
    const f = finding("untagged-export", "src/c.ts", "c");
    const index = indexOf([fileRecord("src/c.ts")], [symbolRecord("src/c.ts", "c", [owns("x-t-c")])]);
    assert.deepEqual(outcomes(resolveFindings([f], [], index)), ["src/c.ts#c:tagged"]);
  });

  it("post: untagged-export outcome is fixed when the symbol still has no topic", () => {
    const f = finding("untagged-export", "src/c.ts", "c");
    const index = indexOf([fileRecord("src/c.ts")], [symbolRecord("src/c.ts", "c", [])]);
    assert.deepEqual(outcomes(resolveFindings([f], [], index)), ["src/c.ts#c:fixed"]);
  });

  it("post: every other rule resolves as fixed", () => {
    const f = finding("malformed-tag", "src/d.ts");
    const index = indexOf([fileRecord("src/d.ts")], []);
    assert.deepEqual(resolveFindings([f], [], index).map((r) => r.outcome), ["fixed"]);
  });
});

// ---------- pure: summarize ----------

describe("summarize", () => {
  const dupA = finding("duplicate-owner", "src/a.ts", "a", "x-t-one");
  const dupB = finding("duplicate-owner", "src/b.ts", "b", "x-t-one");
  const untagged = finding("untagged-export", "src/c.ts", "c");
  const res = (rule: Finding["rule"], outcome: Resolution["outcome"], file = "src/a.ts"): Resolution => ({
    rule,
    file,
    symbol: "s",
    topic: undefined,
    outcome,
  });

  it("post: runs counts events", () => {
    assert.equal(summarize([event({}), event({}), event({})]).runs, 3);
    assert.equal(summarize([]).runs, 0);
  });

  it("post: raised counts each distinct finding (rule, file, symbol, topic) once, however many runs repeat it", () => {
    const repeated = { ...dupA, line: 99, message: "moved" };
    const stats = summarize([
      event({ findings: [dupA, dupB, untagged] }),
      event({ findings: [dupA, dupB] }),
      event({ findings: [repeated, untagged] }),
    ]);
    assert.deepEqual({ ...stats.raised }, { "duplicate-owner": 2, "untagged-export": 1 });
  });

  it("post: findings differing in symbol or topic are distinct", () => {
    const stats = summarize([
      event({ findings: [finding("duplicate-owner", "src/a.ts", "a", "x-t-one")] }),
      event({ findings: [finding("duplicate-owner", "src/a.ts", "a", "x-t-two")] }),
      event({ findings: [finding("duplicate-owner", "src/a.ts", "other", "x-t-one")] }),
    ]);
    assert.equal(stats.raised["duplicate-owner"], 3);
  });

  it("post: resolved counts resolutions per rule, then per outcome, across events", () => {
    const stats = summarize([
      event({ resolved: [res("duplicate-owner", "reused"), res("duplicate-owner", "reused", "src/b.ts")] }),
      event({ resolved: [res("duplicate-owner", "renamed"), res("untagged-export", "tagged")] }),
    ]);
    assert.deepEqual(JSON.parse(JSON.stringify(stats.resolved)), {
      "duplicate-owner": { reused: 2, renamed: 1 },
      "untagged-export": { tagged: 1 },
    });
  });

  it("post: reusedShare is reused / (reused + renamed) over duplicate-owner resolutions", () => {
    const stats = summarize([
      event({
        resolved: [
          res("duplicate-owner", "reused"),
          res("duplicate-owner", "renamed"),
          res("duplicate-owner", "renamed"),
          res("duplicate-owner", "removed"),
          res("duplicate-owner", "fixed"),
          res("untagged-export", "tagged"),
        ],
      }),
    ]);
    assert.equal(stats.reusedShare, 1 / 3);
  });

  it("post: reusedShare is undefined before the first reused or renamed resolution", () => {
    assert.equal(summarize([]).reusedShare, undefined);
    assert.equal(summarize([event({ resolved: [res("duplicate-owner", "removed")] })]).reusedShare, undefined);
  });

  it("post: coverage is tagged / exports of the latest event with wholeRepo true", () => {
    const stats = summarize([
      event({ at: "2026-11-09T10:00:00.000Z", wholeRepo: true, exports: 10, tagged: 2 }),
      event({ at: "2026-11-09T11:00:00.000Z", wholeRepo: true, exports: 8, tagged: 6 }),
      event({ at: "2026-11-09T12:00:00.000Z", wholeRepo: false, exports: 1, tagged: 0 }),
    ]);
    assert.equal(stats.coverage, 0.75);
  });

  it("post: coverage is undefined before a whole-repo run", () => {
    assert.equal(summarize([]).coverage, undefined);
    assert.equal(summarize([event({ wholeRepo: false, exports: 4, tagged: 4 })]).coverage, undefined);
  });

  it("post: medianMs is the median run time of an odd number of runs", () => {
    const stats = summarize([event({ durationMs: 900 }), event({ durationMs: 100 }), event({ durationMs: 300 })]);
    assert.equal(stats.medianMs, 300);
    assert.equal(summarize([]).medianMs, undefined);
  });
});

// ---------- end to end: event log, resolutions, stats ----------

const PAIR = {
  "src/a.ts": `${owner("x-t-one")}export function a() {}\n`,
  "src/b.ts": `${owner("x-t-one")}export function b() {}\n`,
};

function scenario(files: Record<string, string>, change: Record<string, string>) {
  const repo = makeRepo(files);
  try {
    const first = memod(repo.dir, "lint");
    write(repo.dir, change);
    const second = memod(repo.dir, "lint");
    return { first, second, events: readEvents(repo.dir), stats: memod(repo.dir, "stats") };
  } finally {
    repo.cleanup();
  }
}
const outcomeOf = (e: { resolved: { file: string; outcome: string }[] }, file: string) => e.resolved.find((r) => r.file === file)?.outcome;

describe("memod lint event log", () => {
  it("post: every run appends one LintEvent to <git dir>/memod/events.jsonl, whole-repo or --only", () => {
    const repo = makeRepo(PAIR);
    try {
      memod(repo.dir, "lint");
      memod(repo.dir, "lint", "--only", "src/a.ts");
      memod(repo.dir, "lint");
      const events = readEvents(repo.dir);
      assert.equal(events.length, 3);
      assert.deepEqual(events.map((e) => e.wholeRepo), [true, false, true]);
      assert.deepEqual(events[1]!.scope, ["src/a.ts"]);
      assert.deepEqual([...events[0]!.scope].sort(), ["src/a.ts", "src/b.ts"]);
      assert.ok(events.every((e) => typeof e.at === "string" && e.durationMs >= 0));
    } finally {
      repo.cleanup();
    }
  });

  it("post: a clean run is logged too", () => {
    const repo = makeRepo({ "src/a.ts": `${owner("x-t-one")}export function a() {}\n` });
    try {
      assert.equal(memod(repo.dir, "lint").status, 0);
      const [e] = readEvents(repo.dir);
      assert.deepEqual(e!.findings, []);
      assert.equal(e!.exports, 1);
      assert.equal(e!.tagged, 1);
    } finally {
      repo.cleanup();
    }
  });

  it("post: findings carry symbol and topic (duplicate-owner), and symbol (untagged-export)", () => {
    const repo = makeRepo({
      ...PAIR,
      "src/c.ts": `${owner("x-t-c")}export function c() {}\n`,
    });
    try {
      write(repo.dir, { "src/c.ts": `${owner("x-t-c")}export function c() {}\nexport function loose() {}\n` });
      memod(repo.dir, "lint");
      const [e] = readEvents(repo.dir);
      const dup = e!.findings.find((f) => f.rule === "duplicate-owner" && f.file === "src/a.ts");
      assert.equal(dup?.symbol, "a");
      assert.equal(dup?.topic, "x-t-one");
      const loose = e!.findings.find((f) => f.rule === "untagged-export");
      assert.equal(loose?.symbol, "loose");
    } finally {
      repo.cleanup();
    }
  });

  it("post: a duplicate resolved by importing the owner is logged as reused", () => {
    const { first, second, events } = scenario(PAIR, {
      "src/b.ts": `import { a } from "./a.ts";\n${owner("x-t-one")}export function b() { a(); }\n`,
    });
    assert.equal(first.status, 1);
    assert.equal(second.status, 0);
    assert.deepEqual(events[0]!.resolved, []);
    assert.equal(outcomeOf(events[1]!, "src/a.ts"), "reused");
    assert.equal(outcomeOf(events[1]!, "src/b.ts"), "reused");
  });

  it("post: a duplicate resolved by renaming the topic is logged as renamed for the renamed owner", () => {
    const { second, events } = scenario(PAIR, { "src/b.ts": `${owner("x-t-two")}export function b() {}\n` });
    assert.equal(second.status, 0);
    assert.equal(outcomeOf(events[1]!, "src/b.ts"), "renamed");
    assert.equal(outcomeOf(events[1]!, "src/a.ts"), "fixed");
  });

  it("post: a duplicate resolved by deleting the symbol is logged as removed", () => {
    const { events } = scenario(PAIR, { "src/b.ts": `${owner("x-t-other")}export function renamedAway() {}\n` });
    assert.equal(outcomeOf(events[1]!, "src/b.ts"), "removed");
  });

  it("post: a finding that persists is not logged as resolved, even when its line moves", () => {
    const { second, events } = scenario(PAIR, {
      "src/b.ts": `// a comment that shifts every line down\n// and another\n${owner("x-t-one")}export function b() {}\n`,
    });
    assert.equal(second.status, 1);
    assert.deepEqual(events[1]!.resolved, []);
  });

  it("post: untagged-export resolved by adding an owns tag is logged as tagged", () => {
    const base = { "src/a.ts": `${owner("x-t-one")}export function a() {}\n` };
    const repo = makeRepo(base);
    try {
      write(repo.dir, { "src/a.ts": `${owner("x-t-one")}export function a() {}\nexport function loose() {}\n` });
      assert.equal(memod(repo.dir, "lint").status, 1);
      write(repo.dir, { "src/a.ts": `${owner("x-t-one")}export function a() {}\n${owner("x-t-loose")}export function loose() {}\n` });
      assert.equal(memod(repo.dir, "lint").status, 0);
      const e = readEvents(repo.dir)[1]!;
      assert.equal(e.resolved.find((r) => r.rule === "untagged-export")?.outcome, "tagged");
    } finally {
      repo.cleanup();
    }
  });

  it("post: untagged-export resolved by deleting the symbol is logged as removed", () => {
    const base = { "src/a.ts": `${owner("x-t-one")}export function a() {}\n` };
    const repo = makeRepo(base);
    try {
      write(repo.dir, { "src/a.ts": `${owner("x-t-one")}export function a() {}\nexport function loose() {}\n` });
      memod(repo.dir, "lint");
      write(repo.dir, { "src/a.ts": base["src/a.ts"] });
      memod(repo.dir, "lint");
      assert.equal(readEvents(repo.dir)[1]!.resolved.find((r) => r.rule === "untagged-export")?.outcome, "removed");
    } finally {
      repo.cleanup();
    }
  });

  it("post: a --only run resolves only findings in the files it checked", () => {
    const repo = makeRepo(PAIR);
    try {
      memod(repo.dir, "lint");
      write(repo.dir, { "src/b.ts": `${owner("x-t-two")}export function b() {}\n` });
      memod(repo.dir, "lint", "--only", "src/b.ts");
      const e = readEvents(repo.dir)[1]!;
      assert.deepEqual(e.resolved.map((r) => r.file), ["src/b.ts"]);
    } finally {
      repo.cleanup();
    }
  });

  it("post: a failure to write the log never changes the exit code", () => {
    const repo = makeRepo(PAIR);
    try {
      // Block the log directory with a file, so appending fails.
      fs.writeFileSync(`${repo.dir}/.git/memod`, "not a directory");
      const r = memod(repo.dir, "lint");
      assert.equal(r.status, 1);
      assert.match(r.stdout, /duplicate-owner/);
    } finally {
      repo.cleanup();
    }
  });
});

describe("memod stats", () => {
  it("post: prints runs, raised and resolved per rule, reused share, median run time and coverage, and exits 0", () => {
    const { stats } = scenario(PAIR, {
      "src/b.ts": `import { a } from "./a.ts";\n${owner("x-t-one")}export function b() { a(); }\n`,
    });
    assert.equal(stats.status, 0);
    assert.match(stats.stdout, /runs: 2/);
    assert.match(stats.stdout, /duplicate-owner: raised 2, resolved reused 2/);
    assert.match(stats.stdout, /reused share: 100%/);
    assert.match(stats.stdout, /median run: \d+ ms/);
    assert.match(stats.stdout, /coverage.*100%/);
  });

  it("post: reused share counts renamed resolutions against reused ones", () => {
    const repo = makeRepo({
      "src/a.ts": `${owner("x-t-one")}export function a() {}\n`,
      "src/b.ts": `${owner("x-t-one")}export function b() {}\n`,
      "src/c.ts": `${owner("x-t-two")}export function c() {}\n`,
      "src/d.ts": `${owner("x-t-two")}export function d() {}\n`,
    });
    try {
      memod(repo.dir, "lint");
      write(repo.dir, {
        "src/b.ts": `import { a } from "./a.ts";\n${owner("x-t-one")}export function b() { a(); }\n`,
        "src/c.ts": `${owner("x-t-three")}export function c() {}\n`,
        "src/d.ts": `${owner("x-t-four")}export function d() {}\n`,
      });
      memod(repo.dir, "lint");
      // a, b: reused (2). c, d: renamed (2).
      assert.match(memod(repo.dir, "stats").stdout, /reused share: 50%/);
    } finally {
      repo.cleanup();
    }
  });

  it("post: with no runs recorded, stats exits 0 and reports zero runs", () => {
    const repo = makeRepo(PAIR);
    try {
      const r = memod(repo.dir, "stats");
      assert.equal(r.status, 0);
      assert.match(r.stdout, /runs: 0/);
    } finally {
      repo.cleanup();
    }
  });

  it("post: stats does not add an event to the log", () => {
    const repo = makeRepo(PAIR);
    try {
      memod(repo.dir, "lint");
      memod(repo.dir, "stats");
      assert.equal(readEvents(repo.dir).length, 1);
      assert.ok(fs.existsSync(eventLogPath(repo.dir)));
    } finally {
      repo.cleanup();
    }
  });
});
