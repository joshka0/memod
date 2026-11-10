import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { extractRecords } from "../src/extract.pure.ts";
import { lint } from "../src/lint.pure.ts";
import { parseTags } from "../src/tags.pure.ts";
import type { Checks, Finding, Index, SymbolRecord, Tag, TopicSlug } from "../src/types.ts";
import { findings, git, makeRepo, memod, readEvents } from "./support.ts";
import { MANIFEST, AUDIT, BALANCE, LEDGER, LEDGER_ID, OTHER_ENTRY, OTHER_SOURCE, edit, ledger, ledgerRepo, manifestJson, manifestOf, manifestPath, manifestText, read, repoWith, repos, symbolsOf, verifiedRepo } from "./verified-support.ts";

const MAIN = path.resolve(import.meta.dirname, "../src/main.ts");

describe("memod verify: a passing command", () => {
  it("post: records exactly the symbols tagged with the check, keeps other checks and the run text, and exits 0", () => {
    const repo = ledgerRepo("true", { "src/other.ts": OTHER_SOURCE }, OTHER_ENTRY);
    const r = memod(repo.dir, "verify", "ledger-proof");
    assert.equal(r.status, 0, r.stderr);
    const m = manifestJson(repo.dir);
    assert.deepEqual(Object.keys(m).sort(), ["ledger-proof", "other-check"]);
    assert.equal(m["ledger-proof"]!.run, "true");
    assert.deepEqual(Object.keys(m["ledger-proof"]!.covered), [LEDGER_ID]);
    assert.match(m["ledger-proof"]!.covered[LEDGER_ID]!, /^[0-9a-f]+$/);
    assert.deepEqual(m["other-check"], OTHER_ENTRY["other-check"]);
  });

  it("post: records every symbol tagged with the check, across files, and no untagged symbol", () => {
    const second = "/**\n * owns: [[x-billing-charge]]\n * verified: ledger-proof\n */\nexport function fee(): number {\n  return 2;\n}\n\n/**\n * owns: [[x-billing-waiver-rule]]\n */\nexport function waiver(): number {\n  return 0;\n}\n";
    const repo = ledgerRepo("true", { "src/fees.ts": second });
    assert.equal(memod(repo.dir, "verify", "ledger-proof").status, 0);
    assert.deepEqual(Object.keys(manifestJson(repo.dir)["ledger-proof"]!.covered).sort(), ["src/fees.ts#fee", LEDGER_ID]);
  });

  it("post: afterwards memod lint reports no stale-verification, where it reported one before", () => {
    const repo = ledgerRepo();
    const before = findings(memod(repo.dir, "lint").stdout);
    assert.ok(before.some((f) => f.rule === "stale-verification" && f.file === LEDGER), "the unrecorded symbol must be reported before the run");
    assert.equal(memod(repo.dir, "verify", "ledger-proof").status, 0);
    const after = memod(repo.dir, "lint");
    assert.equal(after.status, 0, after.stdout + after.stderr);
    assert.deepEqual(findings(after.stdout), []);
  });

  it("post: records over an earlier entry, dropping a symbol that no longer carries the tag", () => {
    const stale = { "ledger-proof": { run: "true", covered: { [LEDGER_ID]: "0123456789abcdef", "src/gone.ts#removed": "fedcba9876543210" } } };
    const repo = repoWith({ [LEDGER]: ledger(), [MANIFEST]: `${JSON.stringify(stale)}\n` });
    assert.equal(memod(repo.dir, "verify", "ledger-proof").status, 0);
    assert.deepEqual(Object.keys(manifestJson(repo.dir)["ledger-proof"]!.covered), [LEDGER_ID]);
  });

  it("post: runs the command in the repo root", () => {
    const repo = ledgerRepo("test -f memod.checks.json");
    const r = memod(repo.dir, "verify", "ledger-proof");
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(Object.keys(manifestJson(repo.dir)["ledger-proof"]!.covered), [LEDGER_ID]);
  });

  it("post: a command that edits an untagged symbol or a doc comment during the run still passes", () => {
    const rewrite = (from: string, to: string) =>
      `node -e 'const fs=require("fs");const p="${LEDGER}";fs.writeFileSync(p,fs.readFileSync(p,"utf8").replace(${JSON.stringify(from)},${JSON.stringify(to)}))'`;
    for (const [from, to] of [
      ["return entries.length;", "return entries.length + 0;"],
      [" * owns: [[x-books-net-position]]\n", " * owns: [[x-books-net-position]]\n * post: returns cents\n"],
    ] as const) {
      const repo = ledgerRepo(rewrite(from, to));
      const r = memod(repo.dir, "verify", "ledger-proof");
      assert.equal(r.status, 0, r.stderr);
      assert.ok(read(repo.dir, LEDGER).includes(to), "the command must have run");
      assert.deepEqual(Object.keys(manifestJson(repo.dir)["ledger-proof"]!.covered), [LEDGER_ID]);
    }
  });

  it("post: appends no event to the lint event log", () => {
    const repo = ledgerRepo();
    memod(repo.dir, "lint");
    assert.equal(readEvents(repo.dir).length, 1);
    memod(repo.dir, "verify", "ledger-proof");
    assert.equal(readEvents(repo.dir).length, 1);
  });
});

describe("memod verify: nothing is recorded", () => {
  it("post: exits 2 and writes nothing when the manifest holds no such check", () => {
    const repo = ledgerRepo();
    const bytes = manifestText(repo.dir);
    const r = memod(repo.dir, "verify", "tax-proof");
    assert.equal(r.status, 2);
    assert.equal(manifestText(repo.dir), bytes);
  });

  it("post: exits 2 and creates no manifest when the repo has none", () => {
    const repo = repoWith({ [LEDGER]: ledger() });
    assert.equal(memod(repo.dir, "verify", "ledger-proof").status, 2);
    assert.equal(fs.existsSync(manifestPath(repo.dir)), false);
  });

  it("post: exits 1 and leaves the manifest bytes alone when the command fails", () => {
    const repo = ledgerRepo("false");
    const bytes = manifestText(repo.dir);
    const r = memod(repo.dir, "verify", "ledger-proof");
    assert.equal(r.status, 1);
    assert.equal(manifestText(repo.dir), bytes);
    assert.ok(findings(memod(repo.dir, "lint").stdout).some((f) => f.rule === "stale-verification"), "a failed run must not silence the finding");
  });

  it("post: exits 1 and leaves a recorded entry alone when the command fails on later code", () => {
    const repo = verifiedRepo();
    edit(repo.dir, LEDGER, ") - fees", ") + fees");
    fs.writeFileSync(manifestPath(repo.dir), manifestText(repo.dir).replace('"run": "true"', '"run": "false"'));
    const bytes = manifestText(repo.dir);
    assert.equal(memod(repo.dir, "verify", "ledger-proof").status, 1);
    assert.equal(manifestText(repo.dir), bytes);
  });

  it("post: exits 1 and leaves the manifest bytes alone when no symbol carries the tag", () => {
    const repo = repoWith({
      "src/plain.ts": "/**\n * owns: [[x-misc-constant]]\n */\nexport function plain(): number {\n  return 1;\n}\n",
      "src/other.ts": OTHER_SOURCE,
      [MANIFEST]: manifestOf("true", OTHER_ENTRY),
    });
    const bytes = manifestText(repo.dir);
    const r = memod(repo.dir, "verify", "ledger-proof");
    assert.equal(r.status, 1);
    assert.equal(manifestText(repo.dir), bytes);
  });

  it("post: exits 1 and records nothing when the command changes the code of a covered symbol", () => {
    const rewrite = `node -e 'const fs=require("fs");const p="${LEDGER}";fs.writeFileSync(p,fs.readFileSync(p,"utf8").replace(") - fees", ") + fees"))'`;
    const repo = ledgerRepo(rewrite);
    const bytes = manifestText(repo.dir);
    const r = memod(repo.dir, "verify", "ledger-proof");
    assert.ok(read(repo.dir, LEDGER).includes(") + fees"), "the command must have run");
    assert.equal(r.status, 1);
    assert.equal(manifestText(repo.dir), bytes);
  });

  it("post: a failed verify appends no event to the lint event log", () => {
    const repo = ledgerRepo("false");
    memod(repo.dir, "lint");
    memod(repo.dir, "verify", "ledger-proof");
    assert.equal(readEvents(repo.dir).length, 1);
  });
});

describe("memod lint after verify: which edits make a recorded symbol stale", () => {
  const stale: [string, (dir: string) => void, number][] = [
    ["its code changes", (dir) => edit(dir, LEDGER, ") - fees", ") + fees"), 5],
    ["its code changes by one digit", (dir) => edit(dir, LEDGER, "a + b, 0) - fees", "a + b, 1) - fees"), 5],
    ["it loses its verified tag", (dir) => edit(dir, LEDGER, " * verified: ledger-proof\n", ""), 1],
    ["it is deleted", (dir) => edit(dir, LEDGER, BALANCE, ""), 1],
  ];
  for (const [name, change, line] of stale)
    it(`post: exit 1 with stale-verification when ${name}`, () => {
      const repo = verifiedRepo();
      change(repo.dir);
      const r = memod(repo.dir, "lint");
      assert.equal(r.status, 1, r.stdout + r.stderr);
      const found = findings(r.stdout).filter((f) => f.rule === "stale-verification");
      assert.equal(found.length, 1, r.stdout);
      assert.equal(found[0]!.file, LEDGER);
      assert.equal(found[0]!.line, line);
    });

  const fresh: [string, (dir: string) => void][] = [
    ["only its doc comment changes", (dir) => edit(dir, LEDGER, " * owns: [[x-books-net-position]]\n", " * owns: [[x-books-net-position]]\n * post: returns the net balance in cents\n")],
    ["only another symbol in the file changes", (dir) => edit(dir, LEDGER, "return entries.length;", "return entries.length + 0;")],
    ["lines are added above it", (dir) => fs.writeFileSync(path.join(dir, LEDGER), `// ledger\n\n\n${read(dir, LEDGER)}`)],
  ];
  for (const [name, change] of fresh)
    it(`post: exit 0 and no finding when ${name}`, () => {
      const repo = verifiedRepo();
      change(repo.dir);
      assert.notEqual(git(repo.dir, "status", "--porcelain"), "", "the edit must be real");
      const r = memod(repo.dir, "lint");
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.deepEqual(findings(r.stdout), []);
    });

  it("post: fires in a file that is unchanged against HEAD, when the manifest is the file that changed", () => {
    const repo = verifiedRepo();
    const m = manifestJson(repo.dir);
    m["ledger-proof"]!.covered[LEDGER_ID] = "0123456789abcdef";
    fs.writeFileSync(manifestPath(repo.dir), `${JSON.stringify(m, null, 2)}\n`);
    assert.equal(git(repo.dir, "diff", "--name-only", "--", "src"), "", "no source file may differ from HEAD");
    const r = memod(repo.dir, "lint");
    assert.equal(r.status, 1);
    assert.ok(findings(r.stdout).some((f) => f.rule === "stale-verification" && f.file === LEDGER));
  });

  it("post: reports a tag that names a check the manifest does not hold as malformed-tag, not stale-verification", () => {
    const repo = verifiedRepo();
    edit(repo.dir, LEDGER, " * verified: ledger-proof\n", " * verified: tax-proof\n");
    const all = findings(memod(repo.dir, "lint").stdout);
    assert.deepEqual(all.filter((f) => f.rule === "malformed-tag").map((f) => [f.file, f.line]), [[LEDGER, 5]]);
    // The symbol left ledger-proof, which still records it: that is the line-1 finding, and the only stale one.
    assert.deepEqual(all.filter((f) => f.rule === "stale-verification").map((f) => [f.file, f.line]), [[LEDGER, 1]]);
  });
});

describe("memod stats: a stale-verification finding that verify clears", () => {
  it("post: is raised once and resolved once, however many runs see it", () => {
    const repo = verifiedRepo();
    edit(repo.dir, LEDGER, ") - fees", ") + fees");
    assert.equal(memod(repo.dir, "lint").status, 1);
    assert.equal(memod(repo.dir, "lint").status, 1);
    assert.equal(memod(repo.dir, "verify", "ledger-proof").status, 0);
    assert.equal(memod(repo.dir, "lint").status, 0);
    assert.equal(memod(repo.dir, "lint").status, 0);
    const stats = memod(repo.dir, "stats");
    assert.equal(stats.status, 0);
    assert.match(stats.stdout, /^stale-verification: raised 1, resolved \w+ 1$/m);
  });

  it("post: a second passing verify on unchanged code resolves nothing more", () => {
    const repo = verifiedRepo();
    edit(repo.dir, LEDGER, ") - fees", ") + fees");
    memod(repo.dir, "lint");
    memod(repo.dir, "verify", "ledger-proof");
    memod(repo.dir, "lint");
    memod(repo.dir, "verify", "ledger-proof");
    memod(repo.dir, "lint");
    assert.match(memod(repo.dir, "stats").stdout, /^stale-verification: raised 1, resolved \w+ 1$/m);
  });
});
