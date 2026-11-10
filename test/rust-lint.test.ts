import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { findings, git, makeRepo, memod, write } from "./support.ts";
import { MANIFEST, edit, manifestJson, manifestOf, repoWith } from "./verified-support.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const MAIN = path.join(ROOT, "src/main.ts");

const rsOwner = (topic: string) => `/// owns: [[${topic}]]\n`;
const tsOwner = (topic: string) => `/**\n * owns: [[${topic}]]\n */\n`;

describe("R34-R37: memod lint on a repo with .rs files", () => {
  const repo = makeRepo({
    "src/tracked.rs": "const A: u32 = 1;\n\n/// owns: nope\npub fn f() {}\n",
    "src/session.ts": `${tsOwner("x-rust-session-token")}export function issue() {}\n`,
    "native/session.rs": `${rsOwner("x-rust-session-token")}pub fn issue() {}\n`,
    "src/engine.rs": `use crate::cache::Cache;\n${rsOwner("x-rust-cache-policy")}pub fn run(c: Cache) {}\n`,
    "src/cache.rs": `${rsOwner("x-rust-cache-policy")}pub struct Cache;\npub fn evict() {}\n`,
    "src/other.rs": `${rsOwner("x-rust-unlinked-pair")}pub fn other() {}\n`,
    "src/another.rs": `${rsOwner("x-rust-unlinked-pair")}pub fn another() {}\n`,
    "src/ok.rs": `${rsOwner("x-rust-clean-case")}pub fn ok() {}\n`,
  });
  // Written after the commit, so these files are untracked and count as changed.
  write(repo.dir, {
    "lib/deep/untracked.rs": "/// Prose.\n/// boundary: maybe\npub fn g() {}\n",
    "src/fresh.rs": "pub fn open() {}\npub struct Handle;\npub enum Mode { A }\npub trait Draw {}\npub type Id = u64;\nfn hidden() {}\n",
    "tests/api.rs": "pub fn helper() {}\n",
    "benches/speed.rs": "pub fn bench() {}\n",
    "crates/core/tests/it.rs": "pub fn integration() {}\n",
    "src/bad/open.rs": "pub fn f() {\n  if x {\n",
    "src/bad/close.rs": "}}}\npub fn g() {}\n",
    "src/bad/str.rs": 'const S: &str = "abc\npub fn h() {}\n',
    "src/bad/block.rs": "/* never closed\npub fn i() {}\n",
    "src/bad/empty.rs": "",
  });
  const run = memod(repo.dir, "lint");
  const out = findings(run.stdout);
  after(() => repo.cleanup());

  it("R34: tracked and untracked .rs files are indexed, and a finding prints as file:line  rule  message", () => {
    assert.equal(run.status, 1, run.stderr);
    assert.deepEqual(out.filter((f) => f.rule === "malformed-tag").map((f) => [f.file, f.line]), [["lib/deep/untracked.rs", 2], ["src/tracked.rs", 3]]);
    assert.match(run.stdout, /^lib\/deep\/untracked\.rs:2 {2}malformed-tag {2}\S/m);
  });

  it("R38: lint on malformed Rust files still exits 1 for real findings, and prints nothing on stderr", () => {
    assert.equal(run.stderr, "");
    assert.deepEqual(out.filter((f) => f.file.startsWith("src/bad/") && f.rule === "malformed-tag"), []);
  });

  it("R35: a .rs file and a .ts file that own one topic are duplicate owners on both", () => {
    const dups = out.filter((f) => f.rule === "duplicate-owner" && f.message.includes("x-rust-session-token"));
    assert.deepEqual(dups.map((f) => f.file).sort(), ["native/session.rs", "src/session.ts"]);
  });

  it("R35: two .rs files that own one topic and use one another give no duplicate-owner; unlinked ones give it on both", () => {
    const dups = out.filter((f) => f.rule === "duplicate-owner");
    assert.ok(!dups.some((f) => f.message.includes("x-rust-cache-policy")), dups.map((f) => f.message).join("\n"));
    assert.deepEqual(dups.filter((f) => f.message.includes("x-rust-unlinked-pair")).map((f) => f.file).sort(), ["src/another.rs", "src/other.rs"]);
  });

  it("R36: an exported untagged fn in a changed .rs file is reported at its line; struct, enum, trait, type and private fn are not", () => {
    assert.deepEqual(out.filter((f) => f.rule === "untagged-export" && f.file === "src/fresh.rs").map((f) => [f.line, f.message.includes("open")]), [[1, true]]);
  });

  it("R37: exported untagged fns under tests/ and benches/ need no tags", () => {
    const exempt = ["tests/api.rs", "benches/speed.rs", "crates/core/tests/it.rs"];
    assert.deepEqual(out.filter((f) => exempt.includes(f.file)), []);
  });
});

describe("R39: hooks", () => {
  const BROKEN = "/// owns: not-a-topic\npub fn f() {}\n";
  const CLEAN = "/// owns: [[zz-hooktest-rust-clean]]\npub fn f() {}\n";
  /** The Claude project the edit hook runs in: a throwaway repo, so runs never reach memod's own event log. */
  const project = makeRepo({});
  after(() => project.cleanup());

  function postEdit<T>(text: string, fn: (r: { status: number | null; stdout: string; stderr: string }, file: string) => T): T {
    const file = path.join(project.dir, "src", `zz-hooktest-rust-${process.pid}-${Date.now()}.rs`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    try {
      const r = spawnSync("node", [MAIN, "hook", "claude"], {
        input: JSON.stringify({ tool_input: { file_path: file } }),
        encoding: "utf8",
        env: { ...process.env, CLAUDE_PROJECT_DIR: project.dir },
        cwd: os.tmpdir(),
      });
      return fn(r, file);
    } finally {
      fs.rmSync(file, { force: true });
    }
  }

  it("R39: the edit hook advises on an edited .rs file with findings, and exits 0", () => {
    postEdit(BROKEN, (r, file) => {
      assert.equal(r.status, 0, r.stderr);
      const out = JSON.parse(r.stdout);
      assert.equal(out.hookSpecificOutput.hookEventName, "PostToolUse");
      assert.match(out.hookSpecificOutput.additionalContext, /malformed-tag/);
      assert.ok(out.hookSpecificOutput.additionalContext.includes(path.basename(file)));
    });
  });

  it("R39: the edit hook prints nothing for a clean .rs file", () => {
    postEdit(CLEAN, (r) => {
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout, "");
    });
  });

  /** A fixture repo that holds a copy of memod's src, so `node src/main.ts` works from its root. */
  function fixture(files: Record<string, string>) {
    const repo = makeRepo({});
    fs.cpSync(path.join(ROOT, "src"), path.join(repo.dir, "src"), { recursive: true });
    fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(repo.dir, "node_modules"));
    fs.writeFileSync(path.join(repo.dir, ".gitignore"), "node_modules\n");
    fs.copyFileSync(path.join(ROOT, "package.json"), path.join(repo.dir, "package.json"));
    git(repo.dir, "add", "-A");
    git(repo.dir, "commit", "-q", "-m", "memod copy");
    write(repo.dir, files);
    return repo;
  }
  const preCommit = (dir: string) => spawnSync("node", [MAIN, "hook", "pre-commit"], { cwd: dir, encoding: "utf8" });

  it("R39: pre-commit blocks a commit when a staged .rs file has a finding, and says which", () => {
    const repo = fixture({ "native/zz-new.rs": BROKEN });
    try {
      git(repo.dir, "add", "native/zz-new.rs");
      const r = preCommit(repo.dir);
      assert.notEqual(r.status, 0);
      assert.match(`${r.stdout}${r.stderr}`, /native\/zz-new\.rs:1 {2}malformed-tag/);
    } finally {
      repo.cleanup();
    }
  });

  it("R39: pre-commit passes when the staged .rs files are clean, whatever an unstaged .rs file holds", () => {
    const repo = fixture({ "native/zz-broken.rs": BROKEN, "native/zz-clean.rs": CLEAN });
    try {
      git(repo.dir, "add", "native/zz-clean.rs");
      const r = preCommit(repo.dir);
      assert.equal(r.status, 0, r.stdout + r.stderr);
    } finally {
      repo.cleanup();
    }
  });
});

describe("R40: memod verify on a Rust item", () => {
  const LEDGER = "src/ledger.rs";
  const BALANCE = "pub fn balance(deposits: &[i64], fees: &[i64]) -> i64 {\n    deposits.iter().sum::<i64>() - fees.iter().sum::<i64>()\n}\n";
  const source = `/// owns: [[x-books-net-position]]\n/// verified: ledger-proof\n${BALANCE}`;

  it("R40: verify records the tagged item, and a later edit of its body gives stale-verification at the item line", () => {
    const repo = repoWith({ [LEDGER]: source, [MANIFEST]: manifestOf("true") });
    const v = memod(repo.dir, "verify", "ledger-proof");
    assert.equal(v.status, 0, v.stdout + v.stderr);
    const covered = manifestJson(repo.dir)["ledger-proof"]!.covered;
    assert.deepEqual(Object.keys(covered), [`${LEDGER}#balance`]);
    assert.match(covered[`${LEDGER}#balance`]!, /^[0-9a-f]+$/);

    git(repo.dir, "add", "-A");
    git(repo.dir, "commit", "-q", "-m", "verified");
    const clean = memod(repo.dir, "lint");
    assert.equal(clean.status, 0, clean.stdout + clean.stderr);

    edit(repo.dir, LEDGER, ".sum::<i64>() - fees", ".sum::<i64>() + fees");
    const stale = memod(repo.dir, "lint");
    assert.equal(stale.status, 1, stale.stdout + stale.stderr);
    assert.deepEqual(findings(stale.stdout).filter((f) => f.rule === "stale-verification").map((f) => [f.file, f.line]), [[LEDGER, 3]]);
    assert.ok(!findings(stale.stdout).some((f) => f.rule === "malformed-tag"), "verified: must be supported on Rust items");
  });
});
