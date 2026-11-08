import assert from "node:assert/strict";
import { describe, it } from "node:test";
import fs from "node:fs";
import path from "node:path";
import { commitAll, git, makeRepo, memod } from "./support.ts";

interface Group {
  signals: string[];
  symbols: { file: string; name: string }[];
  evidence: string[];
}

/** Parses `memod report` output: `[signals]`, indented `file:line  name` rows, indented `evidence:` rows. */
function parseReport(stdout: string): Group[] {
  const groups: Group[] = [];
  for (const line of stdout.split("\n")) {
    const head = /^\[(.*)\]$/.exec(line);
    if (head) {
      groups.push({ signals: head[1]!.split(",").map((s) => s.trim()), symbols: [], evidence: [] });
      continue;
    }
    const g = groups.at(-1);
    if (!g) continue;
    const ev = /^\s+evidence: (.*)$/.exec(line);
    const row = /^\s+(\S+):\d+\s+(\S+)$/.exec(line);
    if (ev) g.evidence.push(ev[1]!);
    else if (row) g.symbols.push({ file: row[1]!, name: row[2]! });
  }
  return groups;
}

const doc = (topic: string, premise?: string) =>
  `/**\n * owns: [[${topic}]]\n${premise ? ` * premise: ${premise}\n` : ""} */\n`;

/** Files take/release/expire, each owning one topic from `topics` and citing `premise` when given. */
function claimFiles(topics: [string, string, string], premise?: string): Record<string, string> {
  const names = ["take", "release", "expire"];
  return Object.fromEntries(names.map((n, i) => [`src/${n}.ts`, `${doc(topics[i]!, premise)}export function ${n}() {}\n`]));
}

/** Appends a line to every file in `files` and commits; returns the new SHA. */
function touchCommit(dir: string, files: string[], n: number): string {
  for (const f of files) fs.appendFileSync(path.join(dir, f), `// change ${n}\n`);
  return commitAll(dir, `change ${n}`);
}

describe("memod report", () => {
  it("post: sibling-topics and shared-premise on three files yield one suggestion naming all three symbols", () => {
    const repo = makeRepo(claimFiles(["x-claim-take", "x-claim-release", "x-claim-expire"], "100+1"));
    try {
      const r = memod(repo.dir, "report");
      assert.equal(r.status, 0);
      const groups = parseReport(r.stdout);
      assert.equal(groups.length, 1, r.stdout);
      assert.deepEqual(groups[0]!.symbols.map((s) => s.name).sort(), ["expire", "release", "take"]);
      assert.ok(groups[0]!.signals.includes("sibling-topics"));
      assert.ok(groups[0]!.signals.includes("shared-premise"));
    } finally {
      repo.cleanup();
    }
  });

  it("post: sibling-topics evidence is the shared topic prefix, and shared-premise evidence is the memo ref", () => {
    const repo = makeRepo(claimFiles(["x-claim-take", "x-claim-release", "x-claim-expire"], "100+1"));
    try {
      const g = parseReport(memod(repo.dir, "report").stdout)[0]!;
      assert.ok(g.evidence.includes("topic prefix x-claim"), g.evidence.join("|"));
      assert.ok(g.evidence.includes("premise 100+1"), g.evidence.join("|"));
    } finally {
      repo.cleanup();
    }
  });

  it("post: topics that share only the scope are not sibling-topics", () => {
    const repo = makeRepo(claimFiles(["x-take", "x-release", "x-expire"], "100+1"));
    try {
      const r = memod(repo.dir, "report");
      assert.equal(r.status, 0);
      assert.doesNotMatch(r.stdout, /sibling-topics/);
    } finally {
      repo.cleanup();
    }
  });

  it("post: each Suggestion has at least two signals (one signal alone yields none)", () => {
    const repo = makeRepo(claimFiles(["x-claim-take", "x-claim-release", "x-claim-expire"]));
    try {
      const r = memod(repo.dir, "report");
      assert.equal(r.status, 0);
      assert.doesNotMatch(r.stdout, /sibling-topics/);
      assert.equal(parseReport(r.stdout).length, 0, r.stdout);
    } finally {
      repo.cleanup();
    }
  });

  it("post: each Suggestion names at least three symbols (two symbols with every signal yield none)", () => {
    const files = claimFiles(["x-claim-take", "x-claim-release", "x-claim-expire"], "100+1");
    delete files["src/expire.ts"];
    const repo = makeRepo(files);
    try {
      assert.equal(parseReport(memod(repo.dir, "report").stdout).length, 0);
    } finally {
      repo.cleanup();
    }
  });

  it("post: each Suggestion spans at least two files (three symbols in one file yield none)", () => {
    const body = ["take", "release", "expire"]
      .map((n) => `${doc(`x-claim-${n}`, "100+1")}export function ${n}() {}\n`)
      .join("\n");
    const repo = makeRepo({ "src/claims.ts": body });
    try {
      assert.equal(parseReport(memod(repo.dir, "report").stdout).length, 0);
    } finally {
      repo.cleanup();
    }
  });

  it("post: shared-premise groups symbols that cite one memo ref, and leaves out symbols citing another", () => {
    const files = claimFiles(["x-aa-take", "x-bb-release", "x-cc-expire"], "100+1");
    files["src/other.ts"] = `${doc("x-dd-other", "200+1")}export function other() {}\n`;
    const repo = makeRepo(files);
    try {
      // premise alone is one signal: add co-change as the second.
      const dir = repo.dir;
      const members = ["src/take.ts", "src/release.ts", "src/expire.ts"];
      touchCommit(dir, members, 1);
      touchCommit(dir, members, 2);
      const groups = parseReport(memod(dir, "report").stdout);
      assert.equal(groups.length, 1);
      assert.deepEqual(groups[0]!.symbols.map((s) => s.name).sort(), ["expire", "release", "take"]);
      assert.deepEqual(groups[0]!.signals.sort(), ["co-change", "shared-premise"]);
    } finally {
      repo.cleanup();
    }
  });

  it("post: co-change holds when three commits touch two or more member files", () => {
    const repo = makeRepo(claimFiles(["x-claim-take", "x-claim-release", "x-claim-expire"], "100+1"));
    try {
      const members = ["src/take.ts", "src/release.ts"];
      touchCommit(repo.dir, members, 1);
      touchCommit(repo.dir, members, 2);
      // History: initial (touches all) + 2 commits = 3 commits touching two or more members.
      const g = parseReport(memod(repo.dir, "report").stdout)[0]!;
      assert.ok(g.signals.includes("co-change"), JSON.stringify(g));
    } finally {
      repo.cleanup();
    }
  });

  it("post: co-change does not hold with only two commits touching member files", () => {
    const repo = makeRepo(claimFiles(["x-claim-take", "x-claim-release", "x-claim-expire"], "100+1"));
    try {
      touchCommit(repo.dir, ["src/take.ts", "src/release.ts"], 1);
      // History: initial + 1 = two commits.
      const g = parseReport(memod(repo.dir, "report").stdout)[0]!;
      assert.ok(!g.signals.includes("co-change"), JSON.stringify(g));
    } finally {
      repo.cleanup();
    }
  });

  it("post: commits that touch only one member file do not count toward co-change", () => {
    const repo = makeRepo(claimFiles(["x-claim-take", "x-claim-release", "x-claim-expire"], "100+1"));
    try {
      touchCommit(repo.dir, ["src/take.ts"], 1);
      touchCommit(repo.dir, ["src/release.ts"], 2);
      touchCommit(repo.dir, ["src/expire.ts"], 3);
      const g = parseReport(memod(repo.dir, "report").stdout)[0]!;
      assert.ok(!g.signals.includes("co-change"), JSON.stringify(g));
    } finally {
      repo.cleanup();
    }
  });

  it("post: co-change evidence lists commits a reader can check in git, each touching two or more members", () => {
    const repo = makeRepo(claimFiles(["x-claim-take", "x-claim-release", "x-claim-expire"], "100+1"));
    try {
      touchCommit(repo.dir, ["src/take.ts", "src/release.ts"], 1);
      touchCommit(repo.dir, ["src/take.ts", "src/expire.ts"], 2);
      const g = parseReport(memod(repo.dir, "report").stdout)[0]!;
      const shas = g.evidence.filter((e) => e.startsWith("commit ")).map((e) => e.slice("commit ".length));
      assert.ok(shas.length >= 3, g.evidence.join("|"));
      const members = new Set(g.symbols.map((s) => s.file));
      for (const sha of shas) {
        const touched = git(repo.dir, "show", "--name-only", "--format=", sha).split("\n").filter((f) => members.has(f));
        assert.ok(touched.length >= 2, `${sha} touches ${touched.join(",")}`);
      }
    } finally {
      repo.cleanup();
    }
  });

  it("post: report never fails a build, even in an empty repo or with unparseable files", () => {
    const repo = makeRepo({ "src/broken.ts": "export function (\n" });
    try {
      const r = memod(repo.dir, "report");
      assert.equal(r.status, 0);
    } finally {
      repo.cleanup();
    }
  });
});
