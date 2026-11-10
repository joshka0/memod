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

// ---------- parseTags: the `verified:` tag ----------

describe("parseTags: verified", () => {
  it("post: a verified line gives one verified Tag that names the check", () => {
    const result = parseTags("Summary.\nowns: [[memod-checks]]\nverified: verify-event-log");
    assert.ok(result.ok);
    assert.deepEqual(result.tags, [
      { kind: "owns", topic: "memod-checks" },
      { kind: "verified", check: "verify-event-log" },
    ]);
  });

  it("post: two verified lines give two Tags, one per check, in source order", () => {
    const result = parseTags("verified: ledger-proof\nverified: verify-event-log");
    assert.ok(result.ok);
    assert.deepEqual(result.tags, [
      { kind: "verified", check: "ledger-proof" },
      { kind: "verified", check: "verify-event-log" },
    ]);
  });

  const invalid: [string, string][] = [
    ["uppercase", "verified: Verify-Event-Log"],
    ["a space inside the name", "verified: verify event log"],
    ["an empty value", "verified:"],
    ["an underscore", "verified: verify_event_log"],
  ];
  for (const [name, line] of invalid)
    it(`post: a verified value with ${name} fails with the 1-based line of the tag`, () => {
      const result = parseTags(`Prose first.\n${line}\npost: later line is fine`);
      assert.ok(!result.ok);
      assert.equal(result.line, 2);
    });
});

const hashOf = (source: string): string | undefined => symbolsOf(source).balance.codeHash;

describe("extractRecords: codeHash", () => {
  it("post: a symbol with a verified tag carries a codeHash, and a symbol without the tag carries none", () => {
    const { balance, audit } = symbolsOf(ledger());
    assert.match(balance.codeHash ?? "", /^[0-9a-f]+$/);
    assert.equal(audit.codeHash, undefined);
  });

  it("post: a symbol tagged for two checks carries one codeHash", () => {
    const source = `/**\n * owns: [[x-books-net-position]]\n * verified: ledger-proof\n * verified: tax-proof\n */\n${BALANCE}`;
    const { balance } = symbolsOf(source);
    assert.equal(balance.tags.filter((t) => t.kind === "verified").length, 2);
    assert.equal(balance.codeHash, hashOf(ledger()));
  });

  const same: [string, Parts][] = [
    ["only its doc comment changes", { doc: " * post: returns the net balance in cents\n * decided: fees are subtracted because they leave the account\n" }],
    ["only another symbol in the file changes", { audit: "export function audit(entries: string[]): number {\n  return entries.filter((e) => e !== '').length;\n}\n" }],
    ["lines are added above it, so it moves down", { top: "// header\n\n\n\n" }],
    ["blank lines sit between its doc comment and its code", { gap: "\n\n" }],
  ];
  for (const [name, parts] of same)
    it(`post: the codeHash stays the same when ${name}`, () => {
      assert.equal(hashOf(ledger(parts)), hashOf(ledger()));
    });

  const different: [string, string][] = [
    ["an operator", BALANCE.replace(") - fees", ") + fees")],
    ["one digit", BALANCE.replace("a + b, 0) - fees", "a + b, 1) - fees")],
    ["an identifier", BALANCE.replace("deposits.reduce", "deposit.reduce")],
    ["a type annotation", BALANCE.replace("): number {", "): bigint {")],
  ];
  for (const [name, balance] of different)
    it(`post: the codeHash changes when one character of the code changes (${name})`, () => {
      assert.notEqual(balance, BALANCE);
      assert.notEqual(hashOf(ledger({ balance })), hashOf(ledger()));
    });
});
