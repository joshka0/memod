import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { command, inRepo } from "./graph-test-support.ts";
import { change, changed, historyGraph, LANGUAGES, symbolChanges } from "./code-hash-history-support.ts";
import { git } from "./support.ts";

// Genuine cache produced by 1fa2df7^ with the matching sources below, using
// that commit's real CLI and this checkout's installed parser. No current
// reader was used to invent its schema, parser id, or absent codeHash fields.
const oldCacheText = fs.readFileSync(path.join(import.meta.dirname, "code-hash-pre-adr4-cache.json"), "utf8");

describe("ADR 0004 cache and verified compatibility", () => {
  it("G149: the checked-in verification manifest still passes the real repo lint", () => {
    const root = path.resolve(import.meta.dirname, "..");
    const manifest = fs.readFileSync(path.join(root, "memod.checks.json"), "utf8");
    assert.equal(manifest, git(root, "show", "HEAD:memod.checks.json"));
    const r = command(root, "lint");
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.doesNotMatch(r.stdout + r.stderr, /stale-verification/);
    assert.equal(fs.readFileSync(path.join(root, "memod.checks.json"), "utf8"), manifest);
  });

  it("G164: a genuine pre-ADR cache reparses every language, then history still selects only g", () => {
    const files = Object.fromEntries(LANGUAGES.map((l) => [l.file, l.source()]));
    inRepo(files, (dir) => {
      git(dir, "update-index", "--refresh");
      const cacheFile = path.join(dir, ".git", "memod", "index-cache.json");
      fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
      const old = JSON.parse(oldCacheText);
      assert.equal(Object.keys(old.entries).length, Object.keys(files).length);
      for (const records of Object.values(old.entries) as any[]) {
        assert.equal(records.symbols.length, 2);
        for (const s of records.symbols) assert.equal("codeHash" in s, false);
      }
      fs.writeFileSync(cacheFile, oldCacheText);
      const r = command(dir, "lint");
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.equal(r.stderr, "");
      const fresh = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
      assert.notEqual(fresh.parser, old.parser, "reader changes must change the parser id");
      assert.deepEqual(Object.keys(fresh.entries).sort(), Object.keys(old.entries).sort(), "all committed blobs use the historical cache keys");
      for (const records of Object.values(fresh.entries) as any[]) {
        assert.equal(records.symbols.length, 2);
        for (const s of records.symbols) assert.match(s.codeHash, /^[0-9a-f]{16}$/);
      }
      const sha = change(dir, "src/a.ts", LANGUAGES[0]!.source("Original prose.", 3), "g code after cache upgrade");
      assert.deepEqual(changed(historyGraph(dir), sha), symbolChanges("src/a.ts", "g"));
    });
  });
});
