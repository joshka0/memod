import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { extractRecords } from "../src/extract.pure.ts";
import type { Graph } from "../src/graph.pure.ts";
import { command, graph, inRepo } from "./graph-test-support.ts";
import { assertIntent, compare, doc, INTENT_CASES, LANGUAGE_CASES, ZIG_MALFORMED } from "./intent-graph-support.ts";
import { commitAll, findings, git, memodEnv, write } from "./support.ts";

function historyGraph(dir: string): Graph {
  const r = command(dir, "graph", "--history");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, "");
  return JSON.parse(r.stdout);
}
function changed(g: Graph, sha: string): string[] {
  return g.edges.filter((e) => e.kind === "changes" && e.from === `commit:${sha}`).map((e) => e.to).sort();
}
function change(dir: string, source: string, subject: string): string {
  write(dir, { "src/a.ts": source });
  return commitAll(dir, subject);
}
const firstSha = (dir: string) => git(dir, "rev-parse", "HEAD").trim();
const f = doc("owns: [[x-first]]") + "export function f() {\n  return 1;\n}\n";
const g = doc("owns: [[x-second]]") + "export function g() {\n  return 2;\n}\n";
const bodyG = (source: string, n: number) => source.replace("return 2;", `return ${n};`);
const expectedG = ["file:src/a.ts", "symbol:src/a.ts#g"];

// The scratch repositories are deliberately retained: never call makeRepo.cleanup.
describe("intent graph contract through the real CLI", () => {
  for (const c of [...INTENT_CASES, ...LANGUAGE_CASES]) it(c.name, () => inRepo(c.files, (dir) => {
    assertIntent(graph(dir), c);
    if (c.name.startsWith("G124")) {
      const lint = command(dir, "lint", "--only", "src/a.ts");
      assert.equal(lint.status, 1, lint.stderr);
      assert.equal(findings(lint.stdout).filter((f) => f.rule === "malformed-tag").length, 1, lint.stdout);
    }
  }));

  it(ZIG_MALFORMED.name, { todo: "G124: Zig reports malformed verified but retains the comment's tags (Open)" }, () => {
    inRepo(ZIG_MALFORMED.files, (dir) => assertIntent(graph(dir), ZIG_MALFORMED));
  });

  it("G121: graph bytes ignore listed, unlisted, missing and malformed checks manifests", () => {
    const c = INTENT_CASES.find((c) => c.name.startsWith("G121"))!;
    inRepo(c.files, (dir) => {
      const expected = command(dir, "graph");
      assert.equal(expected.status, 0, expected.stderr);
      for (const manifest of [JSON.stringify({ "some-check": { run: "exit 0", covered: {} } }), "{}", "{invalid JSON"]) {
        write(dir, { "memod.checks.json": manifest });
        assert.deepEqual(command(dir, "graph"), expected);
      }
    });
  });

  it("G126: copied, ignored and exs intent is absent, including its target nodes", () => {
    inRepo({ ".gitignore": "ignored.ts\n", "copy/package.json": JSON.stringify({ memod: { copyOf: "../original" } }), "copy/a.ts": doc("decided: copied because excluded", "premise: 1111+1") + "export function copied() {}\n", "script.exs": 'defmodule Script do\n  @doc """\n  decided: script because excluded\n  """\n  def run(), do: :ok\nend\n', "src/a.ts": "export function f() {}\n" }, (dir) => {
      write(dir, { "ignored.ts": doc("verified: ignored-check", "premise: 2222+1") + "export function ignored() {}\n" });
      assert.deepEqual(graph(dir), { nodes: [{ id: "file:src/a.ts", kind: "file", name: "src/a.ts" }, { id: "symbol:src/a.ts#f", kind: "symbol", name: "src/a.ts#f" }], edges: [] });
    });
  });

  it("G127 G130: all node/edge kinds sort and history is a strict extension with exact edges", () => {
    const source = 'import { g } from "./b.ts";\nimport "node:fs";\n' + doc("owns: [[x-first]]", "decided: pure because tests need no fs", "premise: 1234+1", "verified: some-check") + "export function f() { g(); }\n";
    inRepo({ "src/a.ts": source, "src/b.ts": "export function g() {}\n" }, (dir) => {
      const plain = graph(dir);
      const full = historyGraph(dir);
      assert.deepEqual({ nodes: full.nodes.filter((n) => n.kind !== "commit"), edges: full.edges.filter((e) => e.kind !== "changes") }, plain);
      assert.deepEqual([...new Set(full.nodes.map((n) => n.kind))], ["check", "commit", "decision", "file", "memo", "package", "symbol", "topic"]);
      assert.deepEqual([...new Set(full.edges.map((e) => e.kind))], ["changes", "decided", "imports", "owns", "premise", "uses", "verified"]);
      assert.deepEqual(full.nodes.map((n) => n.id), full.nodes.map((n) => n.id).sort());
      assert.deepEqual(full.edges, [...full.edges].sort((a, b) => compare(a.kind, b.kind) || compare(a.from, b.from) || compare(a.to, b.to)));
      const ids = new Set(full.nodes.map((n) => n.id));
      for (const e of full.edges) {
        assert.ok(ids.has(e.from) && ids.has(e.to), JSON.stringify(e));
        if (e.kind === "changes" || ["decided", "verified", "premise"].includes(e.kind)) assert.deepEqual(Object.keys(e).sort(), ["from", "kind", "to"]);
      }
    });
  });

  it("G128: navigation ignores intent; lint reports a recorded symbol losing verified", () => {
    const lines = ["decided: pure because tests need no fs", "premise: 1234+1", "verified: some-check"];
    const tagged = 'import { g } from "./b.ts";\n' + doc("owns: [[x-first]]", ...lines) + "export function f() { g(); }\n";
    // Leave comment line counts fixed so existing line metadata cannot change.
    const plain = lines.reduce((source, line) => source.replace(line, "Ordinary prose."), tagged);
    const hash = extractRecords("src/a.ts", tagged).symbols.find((s) => s.symbol === "f")!.codeHash;
    assert.ok(hash);
    // Keep fleet-memory availability out of this comparison; no memo is marked stale.
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), "memod-intent-mem-"));
    write(bin, { mem: "#!/bin/sh\nexit 0\n" });
    fs.chmodSync(path.join(bin, "mem"), 0o755);
    const run = (dir: string, args: string[]) => memodEnv(dir, { PATH: `${bin}:${process.env.PATH}` }, ...args);
    const common = { "src/b.ts": doc("owns: [[x-second]]") + "export function g() {}\n", "memod.checks.json": JSON.stringify({ "some-check": { run: "exit 0", covered: { "src/a.ts#f": hash } } }) };
    inRepo({ ...common, "src/a.ts": plain }, (before) => inRepo({ ...common, "src/a.ts": tagged }, (after) => {
      for (const args of [["uses", "src/b.ts"], ["uses", "src/b.ts:g"], ["uses", "x-first"], ["path", "src/a.ts", "src/b.ts"], ["view", "Intent comparison", "view.json"]]) {
        const a = run(before, args);
        const b = run(after, args);
        assert.ok(args[0] === "lint" ? a.status === 0 || a.status === 1 : a.status === 0, JSON.stringify({ args, a }));
        assert.deepEqual(b, a, args.join(" "));
      }
      const taggedLint = run(after, ["lint", "--only", "src/a.ts"]);
      assert.deepEqual(taggedLint, { status: 0, stdout: "", stderr: "" });
      const plainLint = run(before, ["lint", "--only", "src/a.ts"]);
      assert.equal(plainLint.status, 1, plainLint.stderr);
      const missing = findings(plainLint.stdout);
      assert.deepEqual(missing.map(({ message, ...location }) => location), [{ file: "src/a.ts", line: 1, rule: "stale-verification" }]);
      assert.match(missing[0]!.message, /^f is recorded for some-check but is gone or has no `verified: some-check` tag(?:;|$)/);
      // Keeping verified while replacing decided/premise with prose leaves lint unchanged.
      write(after, { "src/a.ts": tagged.replace(lines[0]!, "Ordinary prose.").replace(lines[1]!, "Ordinary prose.") });
      assert.deepEqual(run(after, ["lint", "--only", "src/a.ts"]), taggedLint);
    }));
  });

  it("G129: plain graph makes no git log call and an empty commit cannot change bytes", () => {
    inRepo(INTENT_CASES[0]!.files, (dir) => {
      const bin = fs.mkdtempSync(path.join(os.tmpdir(), "memod-intent-git-spy-"));
      const log = path.join(bin, "calls");
      const real = spawnSync("which", ["git"], { encoding: "utf8" });
      assert.equal(real.status, 0, real.stderr);
      // Both paths are system-generated and contain no shell quote characters.
      write(bin, { git: `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexec '${real.stdout.trim()}' "$@"\n` });
      fs.chmodSync(path.join(bin, "git"), 0o755);
      const before = memodEnv(dir, { PATH: `${bin}:${process.env.PATH}` }, "graph");
      assert.equal(before.status, 0, before.stderr);
      assert.doesNotMatch(fs.readFileSync(log, "utf8"), /(^|\s)log(\s|$)/m);
      const graph: Graph = JSON.parse(before.stdout);
      assert.equal(graph.nodes.some((n) => n.kind === "commit"), false);
      assert.equal(graph.edges.some((e) => e.kind === "changes"), false);
      git(dir, "commit", "-q", "--allow-empty", "-m", "empty");
      assert.deepEqual(command(dir, "graph"), before);
    });
  });
});

describe("graph --history in repositories built commit by commit", () => {
  it("G131: all reachable commits have exact full sha, author date and subject, including empty commits", () => {
    inRepo({ "src/a.ts": f + g }, (dir) => {
      change(dir, bodyG(f + g, 3), 'quotes "x" | café \\ and %H');
      git(dir, "commit", "-q", "--allow-empty", "-m", "empty");
      const shas = git(dir, "rev-list", "HEAD").trim().split("\n").sort();
      const nodes = historyGraph(dir).nodes.filter((n) => n.kind === "commit");
      assert.deepEqual(nodes, shas.map((sha) => ({ id: `commit:${sha}`, kind: "commit", name: sha, date: git(dir, "log", "-1", "--format=%aI", sha).trim(), subject: git(dir, "log", "-1", "--format=%s", sha).trim() })));
      for (const node of nodes) assert.match(node.name, /^[a-f0-9]{40}$/);
    });
  });

  it("G132: changing only g's body changes the file and g, never sibling f", () => {
    inRepo({ "src/a.ts": f + g }, (dir) => {
      const sha = change(dir, bodyG(f + g, 3), "only g body");
      assert.deepEqual(changed(historyGraph(dir), sha), expectedG);
    });
  });

  it("G133: adding a decision only to g changes file and g, never f", () => {
    inRepo({ "src/a.ts": f + g }, (dir) => {
      const sha = change(dir, f + g.replace(" * owns: [[x-second]]", " * owns: [[x-second]]\n * decided: x because y"), "only g tags");
      assert.deepEqual(changed(historyGraph(dir), sha), expectedG);
    });
  });

  for (const prefix of [f, ""]) it(`G134: prose-only g comment edit has only a file edge (${prefix ? "second" : "first"} symbol)`, () => {
    const before = prefix + g.replace(" * owns:", " * Original prose.\n * owns:");
    inRepo({ "src/a.ts": before }, (dir) => {
      const sha = change(dir, before.replace("Original prose.", "Edited prose."), "only g prose");
      assert.deepEqual(changed(historyGraph(dir), sha), ["file:src/a.ts"]);
    });
  });

  it("G135: history's selected commits equal graph's symbol changes, excluding worktree", () => {
    inRepo({ "src/a.ts": f + g }, (dir) => {
      change(dir, bodyG(f + g, 3), "only g body");
      change(dir, bodyG(f + g, 3).replace(" * owns: [[x-second]]", " * owns: [[x-second]]\n * decided: x because y"), "only g tags");
      commitAll(dir, "empty");
      write(dir, { "src/a.ts": bodyG(f + g, 4) });
      const full = historyGraph(dir);
      for (const name of ["f", "g"]) {
        const r = command(dir, "history", `src/a.ts:${name}`);
        assert.equal(r.status, 0, r.stderr);
        const selected = [...r.stdout.matchAll(/^\d{4}-\d\d-\d\d ([a-f0-9]{7}) /gm)].map((m) => m[1]).sort();
        const linked = full.edges.filter((e) => e.kind === "changes" && e.to === `symbol:src/a.ts#${name}`).map((e) => e.from.slice("commit:".length, "commit:".length + 7)).sort();
        assert.ok(selected.length > 0, r.stdout);
        assert.deepEqual(linked, selected, r.stdout);
      }
    });
  });

  it("G136: a file rename maps all earlier file and symbol changes to the current path", () => {
    inRepo({ "src/a.ts": f }, (dir) => {
      const first = firstSha(dir);
      const second = change(dir, f.replace("return 1", "return 3"), "change f");
      git(dir, "mv", "src/a.ts", "src/b.ts");
      commitAll(dir, "rename file");
      const full = historyGraph(dir);
      for (const sha of [first, second]) assert.deepEqual(changed(full, sha), ["file:src/b.ts", "symbol:src/b.ts#f"]);
      assert.equal(full.nodes.some((n) => n.id === "file:src/a.ts" || n.id === "symbol:src/a.ts#f"), false);
    });
  });

  it("G137: an owns-preserving symbol rename carries earlier intent changes to its current name", () => {
    const before = doc("owns: [[x-first]]", "decided: x because y") + "export function f() { return 1; }\n";
    inRepo({ "src/a.ts": before }, (dir) => {
      const first = firstSha(dir);
      change(dir, before.replace("function f", "function h"), "rename symbol");
      const full = historyGraph(dir);
      assert.deepEqual(changed(full, first), ["file:src/a.ts", "symbol:src/a.ts#h"]);
      assert.equal(full.nodes.some((n) => n.id === "symbol:src/a.ts#f"), false);
    });
  });

  it("G138: deleting g leaves no g node or edge and the deletion changes its file", () => {
    inRepo({ "src/a.ts": f + g }, (dir) => {
      change(dir, bodyG(f + g, 3), "change g");
      const deletion = change(dir, f, "delete g");
      const full = historyGraph(dir);
      assert.equal(full.nodes.some((n) => n.id === "symbol:src/a.ts#g"), false);
      assert.equal(full.edges.some((e) => e.from === "symbol:src/a.ts#g" || e.to === "symbol:src/a.ts#g"), false);
      assert.ok(changed(full, deletion).includes("file:src/a.ts"));
    });
  });

  it("G139: commits touching only a now-absent file remain isolated commit nodes", () => {
    inRepo({ "src/old.ts": f }, (dir) => {
      const first = firstSha(dir);
      // Preserve the file outside the repo instead of permanently deleting it.
      const retained = fs.mkdtempSync(path.join(os.tmpdir(), "memod-retained-old-"));
      fs.renameSync(path.join(dir, "src/old.ts"), path.join(retained, "old.ts"));
      const deletion = commitAll(dir, "delete old file");
      const full = historyGraph(dir);
      assert.deepEqual(full.nodes.map((n) => n.id).sort(), [first, deletion].map((sha) => `commit:${sha}`).sort());
      assert.deepEqual(full.edges, []);
    });
  });

  it("G140: a conflict-free no-ff merge is isolated; its branch change reaches only g and file", () => {
    inRepo({ "src/a.ts": f + g }, (dir) => {
      const main = git(dir, "branch", "--show-current").trim();
      git(dir, "checkout", "-q", "-b", "feature");
      const branch = change(dir, bodyG(f + g, 3), "branch changes g");
      git(dir, "checkout", "-q", main);
      git(dir, "merge", "-q", "--no-ff", "feature", "-m", "merge feature");
      const merged = firstSha(dir);
      const full = historyGraph(dir);
      assert.ok(full.nodes.some((n) => n.id === `commit:${merged}`));
      assert.deepEqual({ branch: changed(full, branch), merge: changed(full, merged) }, { branch: expectedG, merge: [] });
    });
  });

  it("G141: first commit reaches file and both tagged and untagged symbols", () => {
    inRepo({ "src/a.ts": f + "export function g() {\n  return 2;\n}\n" }, (dir) => assert.deepEqual(changed(historyGraph(dir), firstSha(dir)), ["file:src/a.ts", "symbol:src/a.ts#f", "symbol:src/a.ts#g"]));
  });

  it("G142: an unborn repository prints identical plain and history bytes", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "memod-unborn-"));
    git(dir, "init", "-q");
    write(dir, { "src/a.ts": f });
    const plain = command(dir, "graph");
    assert.equal(plain.status, 0, plain.stderr);
    assert.deepEqual(command(dir, "graph", "--history"), plain);
  });

  it("G143: shallow depth 2 exposes only its commits and treats its boundary as a first commit", () => {
    inRepo({ "src/a.ts": f + "export function g() {\n  return 2;\n}\n" }, (dir) => {
      const second = change(dir, (f + "export function g() {\n  return 2;\n}\n").replace("return 1;", "return 3;"), "second");
      write(dir, { "README.md": "third\n" });
      const third = commitAll(dir, "third");
      const clone = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "memod-shallow-")), "clone");
      git(dir, "clone", "-q", "--depth", "2", `file://${dir}`, clone);
      assert.equal(git(clone, "rev-parse", "--is-shallow-repository").trim(), "true");
      const full = historyGraph(clone);
      assert.deepEqual(full.nodes.filter((n) => n.kind === "commit").map((n) => n.name).sort(), [second, third].sort());
      assert.deepEqual(changed(full, second), ["file:src/a.ts", "symbol:src/a.ts#f", "symbol:src/a.ts#g"]);
      assert.deepEqual(changed(full, third), []);
    });
  });

  it("G144: untracked source has current nodes but receives no historical edge", () => {
    inRepo({ "src/a.ts": f }, (dir) => {
      write(dir, { "src/new.ts": "export function newSymbol() {}\n" });
      const full = historyGraph(dir);
      for (const id of ["file:src/new.ts", "symbol:src/new.ts#newSymbol"]) {
        assert.ok(full.nodes.some((n) => n.id === id));
        assert.equal(full.edges.some((e) => e.kind === "changes" && e.to === id), false);
      }
    });
  });

  it("G145: a commit only to a copied app is isolated, and copied nodes are absent", () => {
    inRepo({ "src/a.ts": f, "copy/package.json": JSON.stringify({ memod: { copyOf: "../src" } }) }, (dir) => {
      write(dir, { "copy/a.ts": doc("decided: copied because excluded") + "export function copied() {}\n" });
      const sha = commitAll(dir, "only copied app");
      const full = historyGraph(dir);
      assert.ok(full.nodes.some((n) => n.id === `commit:${sha}`));
      assert.equal(full.nodes.some((n) => n.name.includes("copy/")), false);
      assert.deepEqual(changed(full, sha), []);
    });
  });

  it("G146: a README-only commit has a commit node with no changes", () => {
    inRepo({ "src/a.ts": f }, (dir) => {
      write(dir, { "README.md": "documentation only\n" });
      const sha = commitAll(dir, "only readme");
      const full = historyGraph(dir);
      assert.ok(full.nodes.some((n) => n.id === `commit:${sha}`));
      assert.deepEqual(changed(full, sha), []);
    });
  });

  it("G147: uncommitted body edits add no worktree node/edge and leave committed history intact", () => {
    inRepo({ "src/a.ts": f + g }, (dir) => {
      change(dir, bodyG(f + g, 3), "committed g");
      const before = historyGraph(dir);
      write(dir, { "src/a.ts": bodyG(f + g, 4) });
      const after = historyGraph(dir);
      assert.deepEqual(after, before);
      assert.equal(after.nodes.some((n) => n.id === "commit:worktree"), false);
      assert.equal(after.edges.some((e) => e.from === "commit:worktree"), false);
    });
  });

  it("G148: repeat plain/history runs and a clone have identical bytes; reversed creation keeps plain bytes", () => {
    const files = { "src/a.ts": f + doc("decided: x because y", "premise: 1234+1", "verified: some-check") + "export function g() { return 2; }\n", "src/b.ts": 'import { g } from "./a.ts";\nexport function h() { g(); }\n' };
    inRepo(files, (dir) => {
      change(dir, bodyG(files["src/a.ts"], 3), "change g");
      const plain = command(dir, "graph");
      const history = command(dir, "graph", "--history");
      assert.equal(plain.status, 0, plain.stderr);
      assert.equal(history.status, 0, history.stderr);
      assert.deepEqual(command(dir, "graph"), plain);
      assert.deepEqual(command(dir, "graph", "--history"), history);
      const clone = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "memod-clone-")), "clone");
      git(dir, "clone", "-q", dir, clone);
      assert.deepEqual(command(clone, "graph", "--history"), history);
      const current = { ...files, "src/a.ts": bodyG(files["src/a.ts"], 3) };
      inRepo(Object.fromEntries(Object.entries(current).reverse()), (reversed) => assert.deepEqual(command(reversed, "graph"), plain));
    });
  });
});
