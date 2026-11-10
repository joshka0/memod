import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { type LintEvent, previousFindings } from "../src/stats.pure.ts";
import type { Finding } from "../src/types.ts";
import { makeRepo, memod, readEvents, write } from "./support.ts";

// Contract: `memod stats` counts a finding as resolved, exactly once, when its file is deleted.

const owner = (topic: string) => `/**\n * owns: [[${topic}]]\n */\n`;
const copy = (name: string, topic = "x-pay-tax") => `${owner(topic)}export function ${name}() {}\n`;
const DUP = { "src/a.ts": copy("a"), "src/b.ts": copy("b") };

const remove = (dir: string, file: string) => fs.rmSync(path.join(dir, file));
const statsLine = (dir: string, rule: string): string => {
  const r = memod(dir, "stats");
  assert.equal(r.status, 0, r.stderr);
  const line = r.stdout.split("\n").find((l) => l.startsWith(`${rule}:`));
  assert.ok(line, `no ${rule} line in:\n${r.stdout}`);
  return line;
};
const outcomesOf = (dir: string, i: number) =>
  readEvents(dir)[i]!.resolved.map((r) => `${r.file} ${r.outcome}`).sort();
const allResolved = (dir: string) => readEvents(dir).flatMap((e) => e.resolved);

// ---- pure contract of previousFindings (failure list D1 to D5, D8) ----

const dup = (file: string): Finding =>
  ({ rule: "duplicate-owner", file, line: 1, symbol: "f", topic: "x-pay-tax", message: "m" }) as Finding;

function ev(worktree: string | undefined, o: { whole: boolean; scope: string[]; findings?: Finding[] }): LintEvent {
  return {
    at: "2026-11-09T00:00:00Z",
    memodVersion: "t",
    ...(worktree === undefined ? {} : { worktree }),
    scope: o.scope,
    wholeRepo: o.whole,
    durationMs: 1,
    findings: o.findings ?? [],
    resolved: [],
    exports: 0,
    tagged: 0,
  };
}

const byFile = (fs: readonly Finding[]) => [...fs].sort((x, y) => x.file.localeCompare(y.file));

describe("previousFindings after a file is deleted", () => {
  const raised = ev("A", { whole: true, scope: ["a.ts", "b.ts"], findings: [dup("a.ts"), dup("b.ts")] });

  it("D1: a whole-repo run returns the finding of a file that is no longer in scope", () => {
    assert.deepEqual(byFile(previousFindings([raised], ["b.ts"], "A", true)), [dup("a.ts"), dup("b.ts")]);
  });

  it("D2: once a whole-repo event no longer holds the deleted file, a later whole-repo run does not return it again", () => {
    const afterDelete = ev("A", { whole: true, scope: ["b.ts"] });
    assert.deepEqual(previousFindings([raised, afterDelete], ["b.ts"], "A", true), []);
    const twice = [raised, afterDelete, ev("A", { whole: true, scope: ["b.ts"] })];
    assert.deepEqual(previousFindings(twice, ["b.ts"], "A", true), []);
  });

  it("D3: an --only run returns findings of its scope only, not of files outside it", () => {
    assert.deepEqual(previousFindings([raised], ["b.ts"], "A", false), [dup("b.ts")]);
    assert.deepEqual(previousFindings([raised], [], "A", false), []);
  });

  it("D4: another worktree's finding on the deleted file does not count", () => {
    const other = ev("B", { whole: true, scope: ["a.ts"], findings: [dup("a.ts")] });
    assert.deepEqual(previousFindings([other], ["b.ts"], "A", true), []);
    const mixed = [other, ev("A", { whole: true, scope: ["b.ts"], findings: [dup("b.ts")] })];
    assert.deepEqual(previousFindings(mixed, ["b.ts"], "A", true), [dup("b.ts")]);
  });

  it("D5: an event with no worktree id does not count", () => {
    const old = ev(undefined, { whole: true, scope: ["a.ts"], findings: [dup("a.ts")] });
    assert.deepEqual(previousFindings([old], ["b.ts"], "A", true), []);
    assert.deepEqual(previousFindings([old], ["a.ts"], "A", false), []);
  });

  it("D8: a whole-repo event before a file's --only event does not cancel its finding; one after it does", () => {
    const cleanWhole = ev("A", { whole: true, scope: ["a.ts"] });
    const onlyFound = ev("A", { whole: false, scope: ["a.ts"], findings: [dup("a.ts")] });
    assert.deepEqual(previousFindings([cleanWhole, onlyFound], ["b.ts"], "A", true), [dup("a.ts")]);
    assert.deepEqual(previousFindings([onlyFound, cleanWhole], ["b.ts"], "A", true), []);
  });

  it("D7: an --only event on other files after the finding does not hide the deleted file's finding", () => {
    const onlyOther = ev("A", { whole: false, scope: ["c.ts"] });
    assert.deepEqual(byFile(previousFindings([raised, onlyOther], ["b.ts"], "A", true)), [dup("a.ts"), dup("b.ts")]);
  });
});

// ---- end to end through the real CLI (failure list D6, D7, D9 to D11) ----

describe("memod stats: a deleted file resolves its findings once", () => {
  it("D9: deleting one copy of a duplicate counts one removed, plus one fixed for the survivor, and a rerun adds nothing", () => {
    const repo = makeRepo(DUP);
    try {
      assert.equal(memod(repo.dir, "lint").status, 1);
      remove(repo.dir, "src/a.ts");
      const r = memod(repo.dir, "lint");
      assert.equal(r.status, 0, r.stdout);
      assert.deepEqual(outcomesOf(repo.dir, 1), ["src/a.ts removed", "src/b.ts fixed"]);
      const before = statsLine(repo.dir, "duplicate-owner");
      assert.equal(before, "duplicate-owner: raised 2, resolved fixed 1, removed 1");

      assert.equal(memod(repo.dir, "lint").status, 0);
      assert.deepEqual(outcomesOf(repo.dir, 2), []);
      assert.equal(statsLine(repo.dir, "duplicate-owner"), before);
    } finally {
      repo.cleanup();
    }
  });

  it("D10: moving both copies to a new path counts two removed, each once across repeated runs", () => {
    const repo = makeRepo(DUP);
    try {
      assert.equal(memod(repo.dir, "lint").status, 1);
      remove(repo.dir, "src/a.ts");
      remove(repo.dir, "src/b.ts");
      write(repo.dir, { "src/tax.ts": copy("computeTax") });
      assert.equal(memod(repo.dir, "lint").status, 0);
      assert.deepEqual(outcomesOf(repo.dir, 1), ["src/a.ts removed", "src/b.ts removed"]);
      for (let i = 0; i < 2; i++) assert.equal(memod(repo.dir, "lint").status, 0);
      assert.equal(allResolved(repo.dir).length, 2);
      assert.equal(statsLine(repo.dir, "duplicate-owner"), "duplicate-owner: raised 2, resolved removed 2");
    } finally {
      repo.cleanup();
    }
  });

  it("D6: delete, restore with the same finding, then fix counts one resolution per file for the delete and one per file for the fix", () => {
    const repo = makeRepo(DUP);
    try {
      assert.equal(memod(repo.dir, "lint").status, 1);
      remove(repo.dir, "src/a.ts");
      assert.equal(memod(repo.dir, "lint").status, 0);
      write(repo.dir, { "src/a.ts": DUP["src/a.ts"] });
      assert.equal(memod(repo.dir, "lint").status, 1);
      write(repo.dir, { "src/a.ts": copy("a", "x-pay-bonus") });
      assert.equal(memod(repo.dir, "lint").status, 0);

      assert.deepEqual(outcomesOf(repo.dir, 1), ["src/a.ts removed", "src/b.ts fixed"]);
      assert.deepEqual(outcomesOf(repo.dir, 2), [], "restoring the file resolves nothing");
      assert.deepEqual(outcomesOf(repo.dir, 3), ["src/a.ts renamed", "src/b.ts fixed"]);
      assert.equal(statsLine(repo.dir, "duplicate-owner"), "duplicate-owner: raised 2, resolved fixed 2, removed 1, renamed 1");
    } finally {
      repo.cleanup();
    }
  });

  it("D7: --only runs on other files before and after the delete neither hide nor double the deleted file's resolution", () => {
    const repo = makeRepo({ ...DUP, "src/c.ts": copy("c", "x-pay-other") });
    try {
      assert.equal(memod(repo.dir, "lint").status, 1);
      assert.equal(memod(repo.dir, "lint", "--only", "src/c.ts").status, 0);
      remove(repo.dir, "src/a.ts");
      assert.equal(memod(repo.dir, "lint").status, 0);
      assert.deepEqual(outcomesOf(repo.dir, 2), ["src/a.ts removed", "src/b.ts fixed"]);
      assert.equal(memod(repo.dir, "lint", "--only", "src/c.ts").status, 0);
      assert.equal(memod(repo.dir, "lint").status, 0);
      assert.equal(allResolved(repo.dir).filter((r) => r.outcome === "removed").length, 1);
      assert.equal(allResolved(repo.dir).length, 2);
      assert.equal(statsLine(repo.dir, "duplicate-owner"), "duplicate-owner: raised 2, resolved fixed 1, removed 1");
    } finally {
      repo.cleanup();
    }
  });

  it("D3: an --only run after the delete resolves only its own file; the next whole-repo run resolves the deleted file once", () => {
    const repo = makeRepo(DUP);
    try {
      assert.equal(memod(repo.dir, "lint").status, 1);
      remove(repo.dir, "src/a.ts");
      assert.equal(memod(repo.dir, "lint", "--only", "src/b.ts").status, 0);
      assert.deepEqual(outcomesOf(repo.dir, 1), ["src/b.ts fixed"], "the --only run must not resolve the deleted a.ts");
      assert.equal(memod(repo.dir, "lint").status, 0);
      assert.deepEqual(outcomesOf(repo.dir, 2), ["src/a.ts removed"]);
      assert.equal(statsLine(repo.dir, "duplicate-owner"), "duplicate-owner: raised 2, resolved fixed 1, removed 1");
    } finally {
      repo.cleanup();
    }
  });

  it("D11: deleting a file that holds an untagged-export finding counts one removed", () => {
    const repo = makeRepo({ "src/tax.ts": copy("computeTax"), "src/keep.ts": copy("keep", "x-pay-keep") });
    try {
      // untagged-export fires only on changed files: add an untagged export without committing.
      write(repo.dir, { "src/tax.ts": `${copy("computeTax")}export function computeBonus() {}\n` });
      const first = memod(repo.dir, "lint");
      assert.equal(first.status, 1, first.stdout);
      assert.match(first.stdout, /src\/tax\.ts:\d+\s+untagged-export/);
      remove(repo.dir, "src/tax.ts");
      const second = memod(repo.dir, "lint");
      assert.equal(second.status, 0, second.stdout);
      assert.deepEqual(outcomesOf(repo.dir, 1), ["src/tax.ts removed"]);
      assert.equal(memod(repo.dir, "lint").status, 0);
      assert.equal(allResolved(repo.dir).length, 1);
      assert.equal(statsLine(repo.dir, "untagged-export"), "untagged-export: raised 1, resolved removed 1");
    } finally {
      repo.cleanup();
    }
  });
});
