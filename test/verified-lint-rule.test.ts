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

// ---------- lint (pure): stale-verification and malformed-tag ----------

const slug = (s: string) => s as TopicSlug;
const verified = (check: string): Tag => ({ kind: "verified", check });
function sym(file: string, symbol: string, line: number, tags: Tag[], codeHash?: string): SymbolRecord {
  return { id: `${file}#${symbol}`, file, symbol, line, exported: true, tags, ...(codeHash === undefined ? {} : { codeHash }) };
}
const indexOf = (symbols: SymbolRecord[]): Index => ({
  files: [...new Set(symbols.map((s) => s.file))].map((file) => ({ file, header: undefined, imports: [] })),
  symbols,
  members: [], problems: [],
});
const manifest = (entries: Record<string, Record<string, string>>): Checks =>
  Object.fromEntries(Object.entries(entries).map(([name, covered]) => [name, { run: "true", covered }]));
function run(symbols: SymbolRecord[], checks: Checks, changedFiles: string[] = []): readonly Finding[] {
  return lint({ index: indexOf(symbols), changedPremises: new Set(), changedFiles: new Set(changedFiles), checks });
}
const ofRule = (all: readonly Finding[], rule: Finding["rule"]) => all.filter((f) => f.rule === rule);
const owns = (topic: string): Tag => ({ kind: "owns", topic: slug(topic) });

describe("lint (pure): stale-verification on a tagged symbol", () => {
  const tagged = sym("src/ledger.ts", "balance", 12, [owns("x-books-net-position"), verified("ledger-proof")], "h-now");

  it("post: no finding when the recorded hash equals the codeHash", () => {
    assert.deepEqual(run([tagged], manifest({ "ledger-proof": { "src/ledger.ts#balance": "h-now" } })), []);
  });

  it("post: one stale-verification at the symbol when the recorded hash differs from the codeHash", () => {
    const all = run([tagged], manifest({ "ledger-proof": { "src/ledger.ts#balance": "h-before" } }));
    assert.equal(all.length, 1);
    assert.equal(all[0]!.rule, "stale-verification");
    assert.equal(all[0]!.file, "src/ledger.ts");
    assert.equal(all[0]!.line, 12);
    assert.equal(all[0]!.symbol, "balance");
  });

  it("post: one stale-verification when the check holds no entry for the tagged symbol", () => {
    const all = run([tagged], manifest({ "ledger-proof": {} }));
    assert.deepEqual(all.map((f) => [f.rule, f.file, f.line]), [["stale-verification", "src/ledger.ts", 12]]);
  });

  it("post: fires in a file that is in changedFiles and in one that is not", () => {
    const checks = manifest({ "ledger-proof": { "src/ledger.ts#balance": "h-before" } });
    for (const changed of [[], ["src/ledger.ts"], ["src/other.ts"]])
      assert.equal(ofRule(run([tagged], checks, changed), "stale-verification").length, 1, `changedFiles ${JSON.stringify(changed)}`);
  });

  it("post: a stale symbol does not hide a current one in the same check, and only the stale one is reported", () => {
    const fees = sym("src/fees.ts", "fee", 3, [owns("x-billing-charge"), verified("ledger-proof")], "f-now");
    const all = run([tagged, fees], manifest({ "ledger-proof": { "src/ledger.ts#balance": "h-before", "src/fees.ts#fee": "f-now" } }));
    assert.deepEqual(all.map((f) => f.symbol), ["balance"]);
  });
});

describe("lint (pure): stale-verification on covered code that left the check", () => {
  const checks = manifest({ "ledger-proof": { "src/ledger.ts#balance": "h-now" } });

  it("post: a recorded symbol that is gone from its file gives a finding at line 1 of that file", () => {
    const other = sym("src/ledger.ts", "audit", 40, [owns("x-books-entry-tally")]);
    const all = run([other], checks);
    assert.deepEqual(all.map((f) => [f.rule, f.file, f.line]), [["stale-verification", "src/ledger.ts", 1]]);
  });

  it("post: a recorded symbol in a file that is gone gives a finding at line 1 of that file", () => {
    const all = run([], manifest({ "ledger-proof": { "src/removed/ledger.ts#balance": "h-now" } }));
    assert.deepEqual(all.map((f) => [f.rule, f.file, f.line]), [["stale-verification", "src/removed/ledger.ts", 1]]);
  });

  it("post: a recorded symbol that lost its tag gives a finding at line 1, not at the symbol", () => {
    const untagged = sym("src/ledger.ts", "balance", 33, [owns("x-books-net-position")]);
    const all = run([untagged], checks);
    assert.deepEqual(all.map((f) => [f.rule, f.file, f.line]), [["stale-verification", "src/ledger.ts", 1]]);
  });

  it("post: a recorded symbol that carries only another check's tag gives a finding for the check that recorded it", () => {
    const retagged = sym("src/ledger.ts", "balance", 33, [owns("x-books-net-position"), verified("tax-proof")], "t-now");
    const all = run([retagged], manifest({ "ledger-proof": { "src/ledger.ts#balance": "h-now" }, "tax-proof": { "src/ledger.ts#balance": "t-now" } }));
    assert.deepEqual(all.map((f) => [f.rule, f.file, f.line]), [["stale-verification", "src/ledger.ts", 1]]);
  });

  it("post: fires whether or not the file is in changedFiles", () => {
    for (const changed of [[], ["src/ledger.ts"]]) assert.equal(run([], checks, changed).length, 1);
  });

  it("post: a symbol recorded for two checks that is gone gives one finding per check", () => {
    const all = run([], manifest({ "ledger-proof": { "src/ledger.ts#balance": "h" }, "tax-proof": { "src/ledger.ts#balance": "t" } }));
    assert.equal(ofRule(all, "stale-verification").length, 2);
  });
});

describe("lint (pure): a tag that names a check the manifest does not hold", () => {
  it("post: malformed-tag at the symbol, and no stale-verification", () => {
    const s = sym("src/ledger.ts", "balance", 12, [owns("x-books-net-position"), verified("ledger-proof")], "h-now");
    const all = run([s], manifest({ "tax-proof": {} }));
    assert.deepEqual(all.map((f) => [f.rule, f.file, f.line]), [["malformed-tag", "src/ledger.ts", 12]]);
  });

  it("post: malformed-tag when the manifest holds no checks at all", () => {
    const s = sym("src/ledger.ts", "balance", 12, [owns("x-books-net-position"), verified("ledger-proof")], "h-now");
    assert.deepEqual(run([s], {}).map((f) => f.rule), ["malformed-tag"]);
  });
});

describe("lint (pure): one symbol tagged for two checks", () => {
  const two = sym("src/ledger.ts", "balance", 12, [owns("x-books-net-position"), verified("ledger-proof"), verified("tax-proof")], "h-now");
  const covers = (ledgerHash: string, taxHash: string) => manifest({ "ledger-proof": { "src/ledger.ts#balance": ledgerHash }, "tax-proof": { "src/ledger.ts#balance": taxHash } });

  it("post: no finding when both checks hold the current hash", () => {
    assert.deepEqual(run([two], covers("h-now", "h-now")), []);
  });

  it("post: a mismatch in one check gives exactly one finding, whichever check it is", () => {
    assert.equal(ofRule(run([two], covers("h-old", "h-now")), "stale-verification").length, 1);
    assert.equal(ofRule(run([two], covers("h-now", "h-old")), "stale-verification").length, 1);
  });

  it("post: a mismatch in both checks gives two findings", () => {
    assert.equal(ofRule(run([two], covers("h-old", "h-older")), "stale-verification").length, 2);
  });

  it("post: a known check that is stale and an unknown check give one stale-verification and one malformed-tag", () => {
    const mixed = sym("src/ledger.ts", "balance", 12, [owns("x-books-net-position"), verified("ledger-proof"), verified("missing-proof")], "h-now");
    const all = run([mixed], manifest({ "ledger-proof": { "src/ledger.ts#balance": "h-old" } }));
    assert.deepEqual(all.map((f) => f.rule).sort(), ["malformed-tag", "stale-verification"]);
  });
});

describe("lint (pure): repos that do not use verified", () => {
  it("post: an empty manifest and no verified tags add no finding of the new kinds, and keep the old ones", () => {
    const owned = sym("src/a.ts", "a", 4, [owns("x-books-ledger-sum")]);
    const bare = sym("src/b.ts", "b", 2, []);
    const all = run([owned, bare], {}, ["src/a.ts", "src/b.ts"]);
    assert.deepEqual(all.map((f) => [f.rule, f.file, f.symbol]), [["untagged-export", "src/b.ts", "b"]]);
  });

  it("post: an empty manifest and an index with nothing in it gives no findings", () => {
    assert.deepEqual(run([], {}), []);
  });
});
