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

// ---------- an unreadable manifest ----------

describe("memod lint: a manifest that cannot be read", () => {
  const PLAIN = { "src/plain.ts": "/**\n * owns: [[x-misc-constant]]\n */\nexport function plain(): number {\n  return 1;\n}\n" };
  const bad: [string, string][] = [
    ["is not JSON", "{ not json"],
    ["is empty", ""],
    ["is a JSON array", "[]"],
    ["holds an entry without run", JSON.stringify({ "ledger-proof": { covered: {} } })],
    ["holds an entry whose run is not a string", JSON.stringify({ "ledger-proof": { run: 5, covered: {} } })],
    ["holds an entry without covered", JSON.stringify({ "ledger-proof": { run: "true" } })],
    ["holds an entry whose covered values are not strings", JSON.stringify({ "ledger-proof": { run: "true", covered: { "src/plain.ts#plain": 7 } } })],
  ];
  for (const [name, text] of bad)
    for (const args of [["lint"], ["lint", "--only", "src/plain.ts"]])
      it(`post: exit 1 with one malformed-tag on ${MANIFEST} and no stack trace when the manifest ${name} (${args.join(" ")})`, () => {
        const repo = repoWith({ ...PLAIN, [MANIFEST]: text });
        const r = memod(repo.dir, ...args);
        assert.equal(r.status, 1, r.stdout + r.stderr);
        const all = findings(r.stdout);
        assert.deepEqual(all.map((f) => [f.rule, f.file]), [["malformed-tag", MANIFEST]]);
        assert.doesNotMatch(r.stdout + r.stderr, /\n\s+at \S+/);
      });

  it("post: a repo with no manifest and no verified tags lints clean with exit 0", () => {
    const repo = repoWith(PLAIN);
    const r = memod(repo.dir, "lint");
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(findings(r.stdout), []);
  });

  it("post: a manifest with no checks lints clean with exit 0", () => {
    const repo = repoWith({ ...PLAIN, [MANIFEST]: "{}\n" });
    const r = memod(repo.dir, "lint");
    assert.equal(r.status, 0, r.stdout + r.stderr);
  });
});

// ---------- hooks ----------

function claudeHook(dir: string, file: string) {
  const r = spawnSync("node", [MAIN, "hook", "claude"], {
    input: JSON.stringify({ tool_input: { file_path: path.join(dir, file) } }),
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
    cwd: os.tmpdir(),
  });
  const additionalContext: string = r.stdout === "" ? "" : JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, additionalContext };
}

function preCommitHook(dir: string, ...stage: string[]) {
  git(dir, "add", ...stage);
  const r = spawnSync("node", [MAIN, "hook", "pre-commit"], { cwd: dir, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

describe("hooks: stale-verification", () => {
  it("post: the edit hook puts the finding of an edited covered file in additionalContext and exits 0", () => {
    const repo = verifiedRepo();
    edit(repo.dir, LEDGER, ") - fees", ") + fees");
    const h = claudeHook(repo.dir, LEDGER);
    assert.equal(h.status, 0, h.stderr);
    assert.match(h.additionalContext, /stale-verification/);
    assert.ok(h.additionalContext.includes(LEDGER));
  });

  it("post: the edit hook prints nothing for a covered file whose code did not change", () => {
    const repo = verifiedRepo();
    edit(repo.dir, LEDGER, "return entries.length;", "return entries.length + 0;");
    const h = claudeHook(repo.dir, LEDGER);
    assert.equal(h.status, 0, h.stderr);
    assert.equal(h.stdout, "");
  });

  it("post: the pre-commit hook blocks a staged covered file that is stale", () => {
    const repo = verifiedRepo();
    edit(repo.dir, LEDGER, ") - fees", ") + fees");
    const h = preCommitHook(repo.dir, LEDGER);
    assert.equal(h.status, 1, h.stdout + h.stderr);
    assert.match(h.stdout, /stale-verification/);
  });

  it("post: the pre-commit hook blocks a staged file whose covered symbol lost its tag", () => {
    const repo = verifiedRepo();
    edit(repo.dir, LEDGER, " * verified: ledger-proof\n", "");
    const h = preCommitHook(repo.dir, LEDGER);
    assert.equal(h.status, 1, h.stdout + h.stderr);
    assert.match(h.stdout, /stale-verification/);
  });

  it("post: the pre-commit hook lets a staged covered file through when only its doc comment changed", () => {
    const repo = verifiedRepo();
    edit(repo.dir, LEDGER, " * owns: [[x-books-net-position]]\n", " * owns: [[x-books-net-position]]\n * post: returns the net balance in cents\n");
    const h = preCommitHook(repo.dir, LEDGER);
    assert.equal(h.status, 0, h.stdout + h.stderr);
  });
});

// ---------- Zig and usage ----------

describe("verified: in a Zig file", () => {
  it("post: a listed Zig verified tag needs a passing run, without a malformed-tag", () => {
    const repo = repoWith({
      "src/ledger.zig": "/// owns: [[x-zig-books-position]]\n/// verified: ledger-proof\npub fn balance() void {}\n",
      [MANIFEST]: manifestOf("true"),
    });
    const r = memod(repo.dir, "lint");
    assert.equal(r.status, 1, r.stdout + r.stderr);
    const f = findings(r.stdout);
    assert.deepEqual(f.map((x) => [x.rule, x.file]), [["stale-verification", "src/ledger.zig"]]);
    assert.match(f[0]!.message, /balance is not recorded for the last passing run of ledger-proof/);
  });

  it("post: a Zig file without the tag gives no such finding", () => {
    const repo = repoWith({ "src/ledger.zig": "/// owns: [[x-zig-books-position]]\npub fn balance() void {}\n", [MANIFEST]: manifestOf("true") });
    const r = memod(repo.dir, "lint");
    assert.doesNotMatch(r.stdout, /not supported in Zig/);
  });
});

describe("memod usage", () => {
  it("post: an unknown command prints usage that lists memod verify, and exits 2", () => {
    const repo = repoWith({});
    const r = memod(repo.dir, "no-such-command");
    assert.equal(r.status, 2);
    assert.match(r.stdout + r.stderr, /memod verify <check>/);
  });
});
