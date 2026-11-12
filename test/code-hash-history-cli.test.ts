import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { command, inRepo } from "./graph-test-support.ts";
import { change, changed, history, historyGraph, LANGUAGES, selected, symbolChanges } from "./code-hash-history-support.ts";
import { commitAll, git, write } from "./support.ts";

const file = "src/a.ts";
const f = "export function f() {\n  return 1;\n}\n";
const g = "export function g() {\n  return 2;\n}\n";
const head = (dir: string) => git(dir, "rev-parse", "HEAD").trim();
const short = (...shas: string[]) => shas.map((s) => s.slice(0, 7)).sort();

// Scratch repos are retained. Every expected edge below comes from G149-G164.
describe("code-hash history contract through the real CLI", () => {
  it("G150: an untagged addition changes only the new symbol", () => inRepo({ [file]: f }, (dir) => {
    const first = head(dir);
    const added = change(dir, file, f + g, "add untagged g");
    assert.deepEqual(changed(historyGraph(dir), added), symbolChanges(file, "g"));
    assert.deepEqual(selected(dir, `${file}:g`), short(added));
    assert.deepEqual(selected(dir, `${file}:f`), short(first));
  }));

  it("G151: deletion is in g history, without an edge to f or an absent g", () => inRepo({ [file]: f + g }, (dir) => {
    const first = head(dir);
    const deleted = change(dir, file, f, "delete g");
    assert.deepEqual(selected(dir, `${file}:g`), short(first, deleted));
    const full = historyGraph(dir);
    assert.deepEqual(changed(full, deleted), symbolChanges(file));
    assert.equal(full.nodes.some((n) => n.id === `symbol:${file}#g`), false);
    assert.equal(full.edges.some((e) => e.to === `symbol:${file}#g`), false);
  }));

  for (const edited of [false, true]) it(`G152: file rename ${edited ? "with" : "without"} a simultaneous code edit`, () => inRepo({ [file]: f }, (dir) => {
    const first = head(dir);
    git(dir, "mv", file, "src/b.ts");
    if (edited) write(dir, { "src/b.ts": f.replace("return 1", "return 3") });
    const renamed = commitAll(dir, "rename file");
    assert.deepEqual(changed(historyGraph(dir), renamed), symbolChanges("src/b.ts", ...(edited ? ["f"] : [])));
    assert.deepEqual(selected(dir, "src/b.ts:f"), short(first, ...(edited ? [renamed] : [])));
  }));

  it("G153: an untagged symbol rename adds h without attributing f's past to it", () => inRepo({ [file]: f }, (dir) => {
    const first = head(dir);
    const renamed = change(dir, file, f.replace("function f", "function h"), "rename f to h");
    const full = historyGraph(dir);
    assert.deepEqual(changed(full, first), symbolChanges(file));
    assert.deepEqual(changed(full, renamed), symbolChanges(file, "h"));
    assert.deepEqual(selected(dir, `${file}:h`), short(renamed));
  }));

  for (const lang of LANGUAGES) it(`G154 G156: ${lang.name} doc edit has no symbol edge; g body edit preserves f`, () => inRepo({ [lang.file]: lang.source() }, (dir) => {
    const first = head(dir);
    const prose = change(dir, lang.file, lang.source("Edited prose."), "only g prose");
    const body = change(dir, lang.file, lang.source("Edited prose.", 3), "only g code");
    const full = historyGraph(dir);
    assert.deepEqual(changed(full, prose), symbolChanges(lang.file));
    assert.deepEqual(changed(full, body), symbolChanges(lang.file, "g"));
    assert.deepEqual(selected(dir, `${lang.file}:g`), short(first, body));
    assert.deepEqual(selected(dir, `${lang.file}:f`), short(first));
  }));

  for (const [ext, before, after] of [
    ["rs", "#[inline]", "#[inline(always)]"],
    ["swift", "@MainActor", "@available(iOS 17, *)"],
  ]) it(`G154: ${ext} attribute-only edits are outside the code hash`, () => {
    const lang = LANGUAGES.find((l) => l.file.endsWith(`.${ext}`))!;
    const source = lang.source().replace(/(pub fn g|public func g)/, `${before}\n$1`);
    inRepo({ [lang.file]: source }, (dir) => {
      const first = head(dir);
      const edited = change(dir, lang.file, source.replace(before!, after!), "only attribute");
      assert.deepEqual(changed(historyGraph(dir), edited), symbolChanges(lang.file));
      assert.deepEqual(selected(dir, `${lang.file}:g`), short(first));
    });
  });

  it("G155: indentation inside g changes g; blank lines between declarations change neither", () => inRepo({ [file]: f + g }, (dir) => {
    const indent = change(dir, file, f + g.replace("  return", "    return"), "indent g");
    const blank = change(dir, file, f + "\n\n" + g.replace("  return", "    return"), "blank lines");
    const full = historyGraph(dir);
    assert.deepEqual(changed(full, indent), symbolChanges(file, "g"));
    assert.deepEqual(changed(full, blank), symbolChanges(file));
  }));

  it("G157: main is distinct from MEMOD_MAIN and a literal dollar name is tracked", () => {
    const source = 'export const MEMOD_MAIN = "main";\n' + f.replace("function f", "function main") + g.replace("function g", "function y$");
    inRepo({ [file]: source }, (dir) => {
      const first = head(dir);
      const main = change(dir, file, source.replace("return 1", "return 3"), "main code");
      const dollar = change(dir, file, source.replace("return 1", "return 3").replace("return 2", "return 4"), "dollar code");
      const full = historyGraph(dir);
      assert.deepEqual(changed(full, main), symbolChanges(file, "main"));
      assert.deepEqual(changed(full, dollar), symbolChanges(file, "y$"));
      assert.deepEqual(selected(dir, `${file}:main`), short(first, main));
      assert.deepEqual(selected(dir, `${file}:y$`), short(first, dollar));
    });
  });

  it("G157: this repository's main history includes b28dec9", () => {
    const root = path.resolve(import.meta.dirname, "..");
    assert.ok(selected(root, "bench/recall.ts:main").includes("b28dec9"));
  });

  it("G158: changing the second Elixir clause and adding a clause both change f", () => {
    const name = "lib/a.ex";
    const source = "defmodule Example do\n  def f(0), do: 0\n  def f(n), do: n + 1\nend\n";
    inRepo({ [name]: source }, (dir) => {
      const first = head(dir);
      const second = change(dir, name, source.replace("n + 1", "n + 2"), "second clause");
      const added = change(dir, name, source.replace("n + 1", "n + 2").replace("  def f(n)", "  def f(-1), do: 0\n  def f(n)"), "add clause");
      const full = historyGraph(dir);
      for (const sha of [second, added]) assert.deepEqual(changed(full, sha), symbolChanges(name, "f"));
      assert.deepEqual(selected(dir, `${name}:f`), short(first, second, added));
    });
  });

  it("G159: declarators share a statement hash; overload-only edits change no symbol", () => {
    const source = "export const a = 1, b = 2;\nexport function f(a: number): void;\nexport function f(a: unknown): void {}\n";
    inRepo({ [file]: source }, (dir) => {
      const first = head(dir);
      const shared = change(dir, file, source.replace("a = 1", "a = 3"), "change a");
      const overload = change(dir, file, source.replace("a = 1", "a = 3").replace("a: number", "a: string"), "only overload signature");
      const full = historyGraph(dir);
      assert.deepEqual(changed(full, shared), symbolChanges(file, "a", "b"));
      assert.deepEqual(changed(full, overload), symbolChanges(file));
      for (const name of ["a", "b"]) assert.deepEqual(selected(dir, `${file}:${name}`), short(first, shared));
      assert.deepEqual(selected(dir, `${file}:f`), short(first));
    });
  });

  it("G160 G140: concurrent branches compare actual parents, even with equal timestamps", () => inRepo({ [file]: f + g }, (dir) => {
    // All commits have the same author and committer second, including the root.
    const main = git(dir, "branch", "--show-current").trim();
    const date = git(dir, "show", "-s", "--format=%aI", "HEAD").trim();
    const commit = (text: string, message: string) => {
      write(dir, { [file]: text });
      git(dir, "add", "-A");
      const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "commit", "-q", "-m", message], { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
      assert.equal(r.status, 0, r.stderr);
      return head(dir);
    };
    git(dir, "checkout", "-q", "-b", "feature");
    const branch = commit(f + g.replace("return 2", "return 3"), "branch g");
    git(dir, "checkout", "-q", main);
    const trunk = commit(f.replace("return 1", "return 4") + g, "main f");
    // Environment-bound merge keeps the merge at the exact same second too.
    const merged = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "merge", "-q", "--no-ff", "feature", "-m", "merge"], { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
    assert.equal(merged.status, 0, merged.stderr);
    const full = historyGraph(dir);
    assert.deepEqual(changed(full, branch), symbolChanges(file, "g"));
    assert.deepEqual(changed(full, trunk), symbolChanges(file, "f"));
    assert.deepEqual(changed(full, head(dir)), []);
    assert.equal(selected(dir, `${file}:g`).includes(trunk.slice(0, 7)), false);
    assert.equal(selected(dir, `${file}:f`).includes(branch.slice(0, 7)), false);
  }));

  it("G161: a conflict resolved with a third body remains an isolated merge node", () => inRepo({ [file]: f + g }, (dir) => {
    const main = git(dir, "branch", "--show-current").trim();
    git(dir, "checkout", "-q", "-b", "feature");
    change(dir, file, f + g.replace("return 2", "return 3"), "branch g");
    git(dir, "checkout", "-q", main);
    change(dir, file, f + g.replace("return 2", "return 4"), "main g");
    const merge = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "merge", "--no-ff", "feature", "-m", "merge"], { cwd: dir, encoding: "utf8" });
    assert.equal(merge.status, 1, merge.stdout + merge.stderr);
    assert.match(fs.readFileSync(path.join(dir, file), "utf8"), /<<<<<<< /);
    const resolved = change(dir, file, f + g.replace("return 2", "return 5"), "third-body resolution");
    assert.equal(git(dir, "show", "-s", "--format=%P", resolved).trim().split(" ").length, 2);
    const full = historyGraph(dir);
    assert.ok(full.nodes.some((n) => n.id === `commit:${resolved}`));
    assert.deepEqual(changed(full, resolved), []);
    assert.equal(selected(dir, `${file}:g`).includes(resolved.slice(0, 7)), false);
  }));

  it("G162: worktree selection is symbol-specific; file prose and untracked symbols are listed", () => inRepo({ [file]: f + g }, (dir) => {
    write(dir, { [file]: f + g.replace("return 2", "return 3") });
    assert.match(history(dir, `${file}:g`), /worktree/);
    write(dir, { [file]: f.replace("return 1", "return 4") + g });
    assert.doesNotMatch(history(dir, `${file}:g`), /worktree/);
    write(dir, { [file]: "/** Only prose. */\n" + f + g });
    assert.match(history(dir, file), /worktree/);
    assert.doesNotMatch(history(dir, `${file}:g`), /worktree/);
    write(dir, { "src/new.ts": f + g });
    for (const name of ["f", "g"]) assert.match(history(dir, `src/new.ts:${name}`), /worktree/);
  }));

  it("G163: Zig string braces, struct bodies, extern semicolons and trailing test blocks stay separate", () => {
    const name = "src/a.zig";
    const source = 'pub fn f() u8 { return "}".len; }\nconst S = struct {\n  x: u8\n};\nextern fn e() void;\ntest "one" { const x = 1; }\n';
    inRepo({ [name]: source }, (dir) => {
      const first = head(dir);
      let current = source;
      const shas: string[] = [];
      for (const [from, to, target] of [["\"}\"", "\"{\"", "f"], ["x: u8", "x: u16", "S"], ["e() void", "e() u8", "e"], ["const x = 1", "const x = 2", ""]]) {
        current = current.replace(from!, to!);
        const sha = change(dir, name, current, `edit ${target || "test block"}`);
        shas.push(sha);
        assert.deepEqual(changed(historyGraph(dir), sha), symbolChanges(name, ...(target ? [target] : [])));
      }
      for (const [i, target] of ["f", "S", "e"].entries()) assert.deepEqual(selected(dir, `${name}:${target}`), short(first, shas[i]!));
    });
  });
});

it("Open: tags on concurrent branches should compare parents", { todo: "Open: tagTimeline still compares the previously listed version" }, () => inRepo({ [file]: f + g }, (dir) => {
  const main = git(dir, "branch", "--show-current").trim();
  git(dir, "checkout", "-q", "-b", "feature");
  change(dir, file, f + "/** decided: x because y */\n" + g, "branch adds g tag");
  git(dir, "checkout", "-q", main);
  const trunk = change(dir, file, f.replace("return 1", "return 4") + g, "main only f");
  git(dir, "merge", "-q", "--no-ff", "feature", "-m", "merge tag branch");
  assert.deepEqual(changed(historyGraph(dir), trunk), symbolChanges(file, "f"));
}));

it("Open: Zig braced return type currently ends the hash before the function body", () => {
  const name = "src/a.zig";
  const source = "pub fn f() struct { x: u8 } {\n  return .{ .x = 1 };\n}\n";
  inRepo({ [name]: source }, (dir) => {
    const first = head(dir);
    const edited = change(dir, name, source.replace(".x = 1", ".x = 2"), "body beyond braced return type");
    assert.deepEqual(changed(historyGraph(dir), edited), symbolChanges(name));
    assert.deepEqual(selected(dir, `${name}:f`), short(first));
  });
});
