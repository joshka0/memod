import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { changed, history, historyGraph, selected, symbolChanges } from "./code-hash-history-support.ts";
import { command, inRepo } from "./graph-test-support.ts";
import { commitAll, git, write } from "./support.ts";

// Expectations derive from ADR 0004 amendment 2 and G170, G175-G179, G237.
// Existing inRepo helpers retain all scratch repositories under the OS temp directory.
const file = "src/a.ts";
const moved = "src/b.ts";
const head = (dir: string) => git(dir, "rev-parse", "HEAD").trim();
const short = (...shas: string[]) => shas.map((sha) => sha.slice(0, 7)).sort();
const symbol = (name: string, value = 1, topic = `x-${name}`, decision = "") =>
  `/**\n * owns: [[${topic}]]\n${decision ? ` * ${decision}\n` : ""} */\nexport function ${name}() {\n  const value = ${value};\n  return value;\n}\n\n\n\n\n`;
const source = (f = 1, g = 1) => symbol("f", f) + symbol("g", g);
const block = (stdout: string, sha: string) => stdout.split("\n\n").find((part) => part.includes(` ${sha.slice(0, 7)} `)) ?? "";
function step(dir: string, files: Record<string, string>, message: string): string {
  write(dir, files);
  return commitAll(dir, message);
}
function feature(dir: string): string {
  const main = git(dir, "branch", "--show-current").trim();
  git(dir, "checkout", "-q", "-b", "feature");
  return main;
}
function merge(dir: string): string {
  git(dir, "merge", "-q", "--no-ff", "feature", "-m", "merge feature");
  return head(dir);
}

describe("merges and renames by parent through the real CLI", () => {
  it("G175: third-body resolution changes only g and the file, and lists all four commits", () => inRepo({ [file]: source() }, (dir) => {
    const root = head(dir);
    const main = feature(dir);
    const branch = step(dir, { [file]: source(1, 2) }, "feature g=2");
    git(dir, "checkout", "-q", main);
    const trunk = step(dir, { [file]: source(1, 3) }, "main g=3");
    const result = spawnSync("git", ["-c", "core.hooksPath=/dev/null", "merge", "--no-ff", "feature", "-m", "merge feature"], { cwd: dir, encoding: "utf8" });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(fs.readFileSync(path.join(dir, file), "utf8"), /<<<<<<< /);
    const resolved = step(dir, { [file]: source(1, 9) }, "resolve g=9");
    assert.equal(git(dir, "show", "-s", "--format=%P", resolved).trim().split(" ").length, 2);
    // Verify this fixture has the dense combined hunk required by the contract.
    assert.match(git(dir, "show", "--format=", "--cc", resolved, "--", file), /^@@@/m);
    const full = historyGraph(dir);
    assert.deepEqual(changed(full, resolved), symbolChanges(file, "g"));
    assert.deepEqual(changed(full, branch), symbolChanges(file, "g"));
    assert.deepEqual(changed(full, trunk), symbolChanges(file, "g"));
    assert.deepEqual(selected(dir, `${file}:g`), short(root, branch, trunk, resolved));
    assert.deepEqual(selected(dir, `${file}:f`), short(root));
    assert.ok(selected(dir, file).includes(resolved.slice(0, 7)));
  }));

  it("G176: a merge taking the tagged file unchanged has no changes edge", () => inRepo({ [file]: source(), "src/other.ts": symbol("other") }, (dir) => {
    const root = head(dir);
    const main = feature(dir);
    const branch = step(dir, { [file]: symbol("f") + symbol("g", 1, "x-g", "decided: x because y") }, "feature tags g");
    git(dir, "checkout", "-q", main);
    const trunk = step(dir, { "src/other.ts": symbol("other", 2) }, "main changes another file");
    const merged = merge(dir);
    assert.equal(git(dir, "rev-parse", `${merged}:${file}`).trim(), git(dir, "rev-parse", `${branch}:${file}`).trim());
    const full = historyGraph(dir);
    assert.deepEqual(changed(full, merged), []);
    assert.deepEqual(changed(full, branch), symbolChanges(file, "g"));
    const out = history(dir, `${file}:g`);
    assert.deepEqual(selected(dir, `${file}:g`), short(root, branch));
    assert.match(block(out, branch), /g  \+ decided: x because y/);
    assert.equal(block(out, trunk), "");
    assert.equal(block(out, merged), "");
    assert.doesNotMatch(out, /worktree/);
  }));

  it("G177: a clean merge combines different symbol bodies without even a file edge", () => inRepo({ [file]: source() }, (dir) => {
    const root = head(dir);
    const main = feature(dir);
    const branch = step(dir, { [file]: source(1, 2) }, "feature changes g");
    git(dir, "checkout", "-q", main);
    const trunk = step(dir, { [file]: source(3, 1) }, "main changes f");
    const merged = merge(dir);
    for (const parent of [trunk, branch]) assert.notEqual(git(dir, "rev-parse", `${merged}:${file}`), git(dir, "rev-parse", `${parent}:${file}`));
    assert.doesNotMatch(git(dir, "show", "--format=", "--cc", merged, "--", file), /^@@@/m);
    const full = historyGraph(dir);
    assert.deepEqual(changed(full, merged), []);
    assert.deepEqual(changed(full, branch), symbolChanges(file, "g"));
    assert.deepEqual(changed(full, trunk), symbolChanges(file, "f"));
    assert.deepEqual(selected(dir, `${file}:g`), short(root, branch));
    assert.deepEqual(selected(dir, `${file}:f`), short(root, trunk));
  }));

  for (const renameOnFeature of [true, false]) it(`G170 G178: file and symbol rename on ${renameOnFeature ? "second" : "first"} parent preserves both branches`, () => {
    const text = (name: string, g = 1) => symbol(name, 1, "x-y") + symbol("g", g) + symbol("h") + symbol("i");
    inRepo({ [file]: text("a") }, (dir) => {
      const root = head(dir);
      const main = feature(dir);
      const rename = () => {
        git(dir, "mv", file, moved);
        return step(dir, { [moved]: text("b") }, "rename file and a to b");
      };
      const branch = renameOnFeature ? rename() : step(dir, { [file]: text("a", 2) }, "feature changes g");
      git(dir, "checkout", "-q", main);
      const trunk = renameOnFeature ? step(dir, { [file]: text("a", 2) }, "main changes g") : rename();
      const merged = merge(dir);
      const renamed = renameOnFeature ? branch : trunk;
      const body = renameOnFeature ? trunk : branch;
      assert.equal(fs.readFileSync(path.join(dir, moved), "utf8"), text("b", 2));
      const full = historyGraph(dir);
      assert.deepEqual(changed(full, root), symbolChanges(moved, "b", "g", "h", "i"));
      assert.deepEqual(changed(full, renamed), symbolChanges(moved, "b"));
      assert.deepEqual(changed(full, body), symbolChanges(moved, "g"));
      assert.deepEqual(changed(full, merged), []);
      const out = history(dir, `${moved}:b`);
      assert.deepEqual(selected(dir, `${moved}:b`), short(root, renamed));
      assert.match(block(out, renamed), /b \(was a\)  renamed/);
      assert.equal(block(out, body), "");
      assert.deepEqual(selected(dir, `${moved}:g`), short(root, body));
      assert.doesNotMatch(out, /worktree/);
    });
  });

  for (const [oldNames, newNames] of [["ac", "bd"], ["a", "bd"], ["ac", "b"]]) {
    it(`G179: ambiguous owns pairing ${oldNames} -> ${newNames} adds symbols without inheriting their past`, () => {
      const text = (names: string) => [...names].map((name) => symbol(name, 1, "x-y")).join("");
      inRepo({ [file]: text(oldNames!) }, (dir) => {
        const root = head(dir);
        const added = step(dir, { [file]: text(newNames!) }, "ambiguous rename candidates");
        const full = historyGraph(dir);
        assert.deepEqual(changed(full, root), symbolChanges(file));
        assert.deepEqual(changed(full, added), symbolChanges(file, ...newNames!));
        for (const name of newNames!) {
          const out = history(dir, `${file}:${name}`);
          assert.deepEqual(selected(dir, `${file}:${name}`), short(added));
          assert.match(block(out, added), new RegExp(`${name}  \\+ owns: \\[\\[x-y\\]\\]`));
          assert.doesNotMatch(out, /\(was .*\)  renamed/);
        }
      });
    });
  }
});

it("cost: prints history and graph wall time for 300 commits including 20 merges", (t) => inRepo({ [file]: source() }, (dir) => {
  const main = git(dir, "branch", "--show-current").trim();
  let f = 1;
  let g = 1;
  for (let i = 0; i < 20; i++) {
    git(dir, "checkout", "-q", "-b", `feature-${i}`);
    step(dir, { [file]: source(f, ++g) }, `feature ${i}`);
    git(dir, "checkout", "-q", main);
    step(dir, { [file]: source(++f, g - 1) }, `main ${i}`);
    git(dir, "merge", "-q", "--no-ff", `feature-${i}`, "-m", `merge ${i}`);
  }
  for (let i = 0; i < 239; i++) step(dir, { [file]: source(++f, g) }, `linear ${i}`);
  assert.equal(git(dir, "rev-list", "--count", "HEAD").trim(), "300");
  assert.equal(git(dir, "rev-list", "--count", "--merges", "HEAD").trim(), "20");
  for (const args of [["history", file], ["graph", "--history"]]) {
    const start = performance.now();
    const result = command(dir, ...args);
    const elapsed = performance.now() - start;
    t.diagnostic(`${args.join(" ")}: ${elapsed.toFixed(1)} ms; 300 commits, 20 merges; retained ${dir}`);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(result.stderr, "");
  }
}));

describe("a merge whose tree is the tree of every parent, through the real CLI", () => {
  it("G237: the merge has no changes edge, and history follows its first parent", () => inRepo({ [file]: source() }, (dir) => {
    const root = head(dir);
    const main = feature(dir);
    const branch = step(dir, { [file]: source(1, 2) }, "feature g=2");
    git(dir, "checkout", "-q", main);
    const trunk = step(dir, { [file]: source(1, 2) }, "main g=2");
    const merged = merge(dir);
    // Verify this fixture has the shape: two parents, and the merge's tree is the tree of each,
    // so git prints the merge's header with no `(from <parent>)` part.
    assert.deepEqual(git(dir, "show", "-s", "--format=%P", merged).trim().split(" "), [trunk, branch]);
    for (const parent of [trunk, branch]) assert.equal(git(dir, "rev-parse", `${merged}^{tree}`).trim(), git(dir, "rev-parse", `${parent}^{tree}`).trim());
    assert.doesNotMatch(git(dir, "log", "-1", "--diff-merges=separate", "--raw", "--pretty=oneline", merged), /\(from /);
    const full = historyGraph(dir);
    assert.deepEqual(changed(full, merged), []);
    assert.deepEqual(changed(full, trunk), symbolChanges(file, "g"));
    // Only the first parent is followed, as `git log -- <path>` follows one of several parents that have the merge's file.
    assert.deepEqual(changed(full, branch), []);
    assert.deepEqual(selected(dir, `${file}:g`), short(root, trunk));
    assert.deepEqual(selected(dir, `${file}:f`), short(root));
    assert.doesNotMatch(history(dir, `${file}:g`), /worktree/);
  }));
});
