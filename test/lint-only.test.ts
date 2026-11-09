import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { findings, makeRepo, memod, write, commitAll } from "./support.ts";

const owner = (topic: string) => `/**\n * owns: [[${topic}]]\n */\n`;
const BAD_TAG = "/**\n * owns: not-a-topic\n */\nexport function f() {}\n";

describe("memod lint --only", () => {
  let repo: { dir: string; cleanup: () => void };
  before(() => {
    repo = makeRepo({
      "src/bad-one.ts": BAD_TAG,
      "src/bad-two.ts": "export function (\n",
      "src/clean.ts": `${owner("x-only-clean")}export function clean() {}\n`,
      "src/dup-a.ts": `${owner("x-only-session")}export function issue() {}\n`,
      "src/dup-b.ts": `${owner("x-only-session")}export function revoke() {}\n`,
    });
  });
  after(() => repo.cleanup());

  it("post: without --only, lint reports findings in every file (baseline for the --only tests)", () => {
    const files = new Set(findings(memod(repo.dir, "lint").stdout).map((f) => f.file));
    assert.deepEqual([...files].sort(), ["src/bad-one.ts", "src/bad-two.ts", "src/dup-a.ts", "src/dup-b.ts"]);
  });

  it("post: --only prints only findings in the named files", () => {
    const r = memod(repo.dir, "lint", "--only", "src/bad-one.ts");
    assert.equal(r.status, 1);
    assert.deepEqual([...new Set(findings(r.stdout).map((f) => f.file))], ["src/bad-one.ts"]);
    assert.doesNotMatch(r.stdout, /bad-two|dup-/);
  });

  it("post: --only counts only findings in the named files, so a clean file exits 0 while other files have findings", () => {
    const r = memod(repo.dir, "lint", "--only", "src/clean.ts");
    assert.equal(r.status, 0);
    assert.equal(findings(r.stdout).length, 0, r.stdout);
  });

  it("post: --only takes every remaining argument as a file", () => {
    const r = memod(repo.dir, "lint", "--only", "src/bad-one.ts", "src/clean.ts", "src/bad-two.ts");
    assert.equal(r.status, 1);
    assert.deepEqual([...new Set(findings(r.stdout).map((f) => f.file))].sort(), ["src/bad-one.ts", "src/bad-two.ts"]);
  });

  it("post: --only accepts an absolute path", () => {
    const r = memod(repo.dir, "lint", "--only", path.join(fs.realpathSync(repo.dir), "src/bad-one.ts"));
    assert.equal(r.status, 1);
    assert.ok(findings(r.stdout).some((f) => f.rule === "malformed-tag"), r.stdout);
    assert.doesNotMatch(r.stdout, /bad-two|dup-/);
  });

  it("post: --only accepts a path relative to the working folder", () => {
    const r = memod(path.join(repo.dir, "src"), "lint", "--only", "bad-one.ts");
    assert.equal(r.status, 1);
    assert.ok(findings(r.stdout).some((f) => f.rule === "malformed-tag"), r.stdout);
    assert.doesNotMatch(r.stdout, /bad-two|dup-/);
  });

  it("post: the whole repo is still indexed, so duplicate-owner reports for the named file", () => {
    const r = memod(repo.dir, "lint", "--only", "src/dup-a.ts");
    assert.equal(r.status, 1);
    const f = findings(r.stdout);
    assert.deepEqual(f.map((x) => `${x.file}:${x.rule}`), ["src/dup-a.ts:duplicate-owner"]);
  });

  it("post: --base placed before --only still applies (untagged-export is relative to the base)", () => {
    const pure = (body: string) =>
      `/**\n * module: [[x-base]]\n * boundary: pure\n * imports: none\n */\n${body}`;
    const r2 = makeRepo({ "src/p.pure.ts": pure(`${owner("x-base-one")}export function one() {}\n`) });
    try {
      write(r2.dir, { "src/p.pure.ts": pure(`${owner("x-base-one")}export function one() {}\nexport function two() {}\n`) });
      commitAll(r2.dir, "add two");
      // --only checks the named file as changed, so `two` is reported even without --base.
      assert.equal(memod(r2.dir, "lint", "--only", "src/p.pure.ts").status, 1);
      const r = memod(r2.dir, "lint", "--base", "HEAD~1", "--only", "src/p.pure.ts");
      assert.equal(r.status, 1);
      assert.deepEqual(findings(r.stdout).map((f) => f.rule), ["untagged-export"]);
    } finally {
      r2.cleanup();
    }
  });

  it("post: usage text documents --only after an unknown command", () => {
    const r = memod(repo.dir, "frobnicate");
    assert.match(`${r.stdout}${r.stderr}`, /memod lint \[--base <ref>\] \[--only <file>\.\.\.\]/);
  });
});
