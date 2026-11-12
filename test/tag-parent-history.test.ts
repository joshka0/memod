import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { extractRecords } from "../src/extract.pure.ts";
import { tagTimeline, type Version } from "../src/history.pure.ts";
import { command, graph, inRepo } from "./graph-test-support.ts";
import { changed, history, historyGraph, selected, symbolChanges } from "./code-hash-history-support.ts";
import { commitAll, findings, git, write } from "./support.ts";

// Contract: ADR 0004 amendment, G165-G170. Scratch repos are retained.
const file = "src/a.ts";
const tag = "decided: x because y";
const symbol = (name: string, decision = "", topic = `x-${name}`, value = 1) =>
  `/**\n * owns: [[${topic}]]\n${decision ? ` * ${decision}\n` : ""} */\nexport function ${name}() {\n  const value = ${value};\n  return value;\n}\n\n\n\n\n`;
const f = symbol("f");
const g = symbol("g");
const head = (dir: string) => git(dir, "rev-parse", "HEAD").trim();
const short = (...shas: string[]) => shas.map((s) => s.slice(0, 7)).sort();
function step(dir: string, source: string, message: string, second = 1): string {
  write(dir, { [file]: source });
  git(dir, "add", "-A");
  const date = `2030-01-01T00:00:${String(second).padStart(2, "0")}Z`;
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "commit", "-q", "-m", message], {
    cwd: dir, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
  });
  assert.equal(r.status, 0, r.stderr);
  return head(dir);
}
function block(stdout: string, sha: string): string {
  return stdout.split("\n\n").find((b) => b.includes(` ${sha.slice(0, 7)} `)) ?? "";
}
function merge(dir: string): string {
  git(dir, "merge", "-q", "--no-ff", "feature", "-m", "merge feature");
  return head(dir);
}
function branches(dir: string, branchSource: string, mainSource: string) {
  const main = git(dir, "branch", "--show-current").trim();
  git(dir, "checkout", "-q", "-b", "feature");
  const branch = step(dir, branchSource, "feature change", 1);
  git(dir, "checkout", "-q", main);
  const trunk = step(dir, mainSource, "main change", 2);
  return { branch, trunk };
}

describe("tags compare actual parents through the real CLI", () => {
  it("G165: linear f and g tag additions select only their own commits", () => inRepo({ [file]: f + g }, (dir) => {
    const first = head(dir);
    const second = step(dir, symbol("f", tag) + g, "tag f");
    const third = step(dir, symbol("f", tag) + symbol("g", tag), "tag g", 2);
    const full = historyGraph(dir);
    assert.deepEqual(changed(full, second), symbolChanges(file, "f"));
    assert.deepEqual(changed(full, third), symbolChanges(file, "g"));
    assert.deepEqual(selected(dir, `${file}:g`), short(first, third));
    assert.match(block(history(dir, `${file}:g`), third), /g  \+ decided: x because y/);
  }));

  it("G166 G167: concurrent tag addition belongs only to its branch; clean merge has no worktree", () => inRepo({ [file]: f + g }, (dir) => {
    const first = head(dir);
    const { branch, trunk } = branches(dir, f + symbol("g", tag), symbol("f", "", "x-f", 4) + g);
    const merged = merge(dir);
    const full = historyGraph(dir);
    assert.deepEqual(changed(full, branch), symbolChanges(file, "g"));
    assert.deepEqual(changed(full, trunk), symbolChanges(file, "f"));
    assert.deepEqual(changed(full, merged), []);
    const out = history(dir, `${file}:g`);
    assert.deepEqual(selected(dir, `${file}:g`), short(first, branch));
    assert.match(block(out, branch), /g  \+ decided: x because y/);
    assert.equal(block(out, trunk), "");
    assert.doesNotMatch(out, /worktree/);
  }));

  it("G167: merging independent symbol tags changes neither tag", () => inRepo({ [file]: f + g }, (dir) => {
    const first = head(dir);
    const { branch, trunk } = branches(dir, f + symbol("g", tag), symbol("f", "decided: p because q") + g);
    const merged = merge(dir);
    const full = historyGraph(dir);
    assert.deepEqual(changed(full, branch), symbolChanges(file, "g"));
    assert.deepEqual(changed(full, trunk), symbolChanges(file, "f"));
    assert.deepEqual(changed(full, merged), []);
    assert.deepEqual(selected(dir, `${file}:f`), short(first, trunk));
    assert.deepEqual(selected(dir, `${file}:g`), short(first, branch));
  }));

  it("G167 G161: CLI lists a third-tag merge and its first-parent tag difference", () => inRepo({ [file]: f + g }, (dir) => {
    branches(dir, f + symbol("g", tag), f + symbol("g", "decided: p because q"));
    const r = spawnSync("git", ["-c", "core.hooksPath=/dev/null", "merge", "--no-ff", "feature", "-m", "merge"], { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(fs.readFileSync(path.join(dir, file), "utf8"), /<<<<<<< /);
    const resolved = step(dir, f + symbol("g", "decided: m because n"), "resolve tag conflict", 3);
    assert.equal(git(dir, "show", "-s", "--format=%P", resolved).trim().split(" ").length, 2);
    const full = historyGraph(dir);
    assert.ok(full.nodes.some((n) => n.id === `commit:${resolved}`));
    assert.deepEqual(changed(full, resolved), symbolChanges(file, "g"));
    const resolution = block(history(dir, `${file}:g`), resolved);
    assert.match(resolution, /g  \+ decided: m because n/);
    assert.match(resolution, /g  - decided: p because q/);
    assert.doesNotMatch(resolution, /[+-] decided: x because y/);
    assert.doesNotMatch(history(dir, `${file}:g`), /worktree/);
  }));

  for (const shallow of [false, true]) it(`G168: ${shallow ? "shallow boundary" : "root"} adds every tag`, () => inRepo({ [file]: f + symbol("g", tag) }, (dir) => {
    if (shallow) {
      // Boundary is a non-root commit whose tags are unchanged from its hidden parent.
      const boundary = step(dir, symbol("f", "", "x-f", 3) + symbol("g", tag), "boundary");
      write(dir, { "README.md": "unrelated\n" });
      commitAll(dir, "tip");
      const clone = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "memod-tags-shallow-")), "clone");
      git(dir, "clone", "-q", "--depth", "2", `file://${dir}`, clone);
      assert.equal(git(clone, "rev-parse", "--is-shallow-repository").trim(), "true");
      const out = history(clone, `${file}:g`);
      assert.deepEqual(selected(clone, `${file}:g`), short(boundary));
      assert.match(block(out, boundary), /g  \+ decided: x because y/);
      assert.ok(changed(historyGraph(clone), boundary).includes(`symbol:${file}#g`));
    } else {
      const first = head(dir);
      assert.match(block(history(dir, `${file}:g`), first), /g  \+ decided: x because y/);
      assert.deepEqual(selected(dir, `${file}:g`), short(first));
    }
  }));

  it("G169: removing a tag belongs only to its branch", () => inRepo({ [file]: f + symbol("g", tag) }, (dir) => {
    const first = head(dir);
    const { branch, trunk } = branches(dir, f + g, symbol("f", "", "x-f", 4) + symbol("g", tag));
    const merged = merge(dir);
    const full = historyGraph(dir);
    assert.deepEqual(changed(full, branch), symbolChanges(file, "g"));
    assert.deepEqual(changed(full, trunk), symbolChanges(file, "f"));
    assert.deepEqual(changed(full, merged), []);
    const out = history(dir, `${file}:g`);
    assert.match(block(out, branch), /g  - decided: x because y/);
    assert.equal(block(out, trunk), "");
    assert.deepEqual(selected(dir, `${file}:g`), short(first, branch));
    assert.doesNotMatch(out, /worktree/);
  }));

  it("G170: an owns-preserving branch rename follows only its actual ancestors", () => inRepo({ [file]: symbol("a", "", "x-y") + g }, (dir) => {
    const first = head(dir);
    const { branch, trunk } = branches(dir, symbol("b", "", "x-y") + g, symbol("a", "", "x-y") + symbol("g", "", "x-g", 4));
    const merged = merge(dir);
    const out = history(dir, `${file}:b`);
    const full = historyGraph(dir);
    assert.deepEqual({
      selected: selected(dir, `${file}:b`),
      renamed: /b \(was a\)  renamed/.test(block(out, branch)),
      mainBlock: block(out, trunk),
      root: changed(full, first),
      branch: changed(full, branch),
      main: changed(full, trunk),
      merge: changed(full, merged),
      worktree: /worktree/.test(out),
    }, {
      selected: short(first, branch), renamed: true, mainBlock: "",
      root: symbolChanges(file, "b", "g"), branch: symbolChanges(file, "b"),
      main: symbolChanges(file, "g"), merge: [], worktree: false,
    }, `retained repo: ${dir}\n${out}`);
  }));
});

// G167's tag rule is also checked independently of CLI history traversal.
it("G167: a merge with a third tag reports the difference from its first parent", () => {
  const version = (sha: string, source: string, ...parents: Version[]): Version => ({ sha, subject: sha, date: "2026-11-12", records: extractRecords(file, source), parents: parents.map((p) => p.records) });
  const root = version("root", g);
  const main = version("main", symbol("g", "decided: p because q"), root);
  const branch = version("branch", symbol("g", tag), root);
  const merged = version("merge", symbol("g", "decided: m because n"), main, branch);
  const changes = tagTimeline([root, main, branch, merged], "g").filter((c) => c.version === merged);
  assert.deepEqual(changes.map((c) => [c.symbol, c.added, c.removed]), [["g", ["decided: m because n"], ["decided: p because q"]]]);
});

const zigFile = "src/ledger.zig";
const zig = "/// owns: [[x-balance]]\n/// verified: ledger-proof\npub fn balance() u8 { return 1; }\n";
const checks = { "memod.checks.json": JSON.stringify({ "ledger-proof": { run: "exit 0", covered: {} } }) };
function verify(dir: string): void {
  const r = command(dir, "verify", "ledger-proof");
  assert.equal(r.status, 0, r.stdout + r.stderr);
}
function lintFindings(dir: string, status: number) {
  const r = command(dir, "lint");
  assert.equal(r.status, status, r.stdout + r.stderr);
  assert.equal(r.stderr, "");
  return findings(r.stdout);
}

describe("Zig verified follows ADR 0001 amendment through the real CLI", () => {
  it("G171: listed check is stale until verify records its code hash and keeps the graph edge", () => inRepo({ [zigFile]: zig, ...checks }, (dir) => {
    const before = lintFindings(dir, 1);
    assert.deepEqual(before.map((f) => [f.file, f.rule]), [[zigFile, "stale-verification"]]);
    assert.match(before[0]!.message, /balance is not recorded for the last passing run of ledger-proof/);
    verify(dir);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, "memod.checks.json"), "utf8"));
    // ADR 0001 hashes code without its doc comment; this expected value is independent of the reader.
    const hash = createHash("sha256").update("pub fn balance() u8 { return 1; }").digest("hex").slice(0, 16);
    assert.equal(manifest["ledger-proof"].covered[`${zigFile}#balance`], hash);
    assert.deepEqual(lintFindings(dir, 0), []);
    assert.ok(graph(dir).edges.some((e) => e.kind === "verified" && e.from === `symbol:${zigFile}#balance` && e.to === "check:ledger-proof"));
  }));

  it("G172: an unlisted Zig check has the same single finding as TypeScript", () => {
    for (const [name, source] of [[zigFile, zig.replace("ledger-proof", "unknown-proof")], ["src/ledger.ts", "/**\n * owns: [[x-balance]]\n * verified: unknown-proof\n */\nexport function balance() { return 1; }\n"]]) {
      inRepo({ [name!]: source!, ...checks }, (dir) => {
        const all = lintFindings(dir, 1);
        assert.deepEqual(all.map((f) => [f.file, f.rule, f.message]), [[name, "malformed-tag", "verified: names unknown-proof, which memod.checks.json does not hold"]]);
      });
    }
  });

  it("G173: a Zig body edit after verify is stale", () => inRepo({ [zigFile]: zig, ...checks }, (dir) => {
    verify(dir);
    write(dir, { [zigFile]: zig.replace("return 1", "return 3") });
    const all = lintFindings(dir, 1);
    assert.deepEqual(all.map((f) => [f.file, f.rule]), [[zigFile, "stale-verification"]]);
    assert.match(all[0]!.message, /balance changed since the last passing run of ledger-proof/);
  }));

  it("G174: a Zig doc-only edit after verify stays current", () => inRepo({ [zigFile]: zig, ...checks }, (dir) => {
    verify(dir);
    write(dir, { [zigFile]: zig.replace("pub fn", "/// post: returns one\npub fn") });
    assert.deepEqual(lintFindings(dir, 0), []);
  }));
});

it("G167: a listed merge that takes its second parent's tags changes no tags", () => {
  const version = (sha: string, source: string, ...parents: Version[]): Version => ({ sha, subject: sha, date: "2026-11-12", records: extractRecords(file, source), parents: parents.map((p) => p.records) });
  const root = version("root", g);
  const main = version("main", g, root);
  const branch = version("branch", symbol("g", tag), root);
  const merged = version("merge", symbol("g", tag), main, branch);
  assert.deepEqual(tagTimeline([root, main, branch, merged], "g").filter((c) => c.version === merged), []);
});
