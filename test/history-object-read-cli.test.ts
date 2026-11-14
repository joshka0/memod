import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, it } from "node:test";
import { changed, selected, symbolChanges } from "./code-hash-history-support.ts";
import { inRepo } from "./graph-test-support.ts";
import { git, write } from "./support.ts";
import type { Graph } from "../src/graph.pure.ts";

// Expectations derive from G238 (docs/graph-failures.md) and ADR 0004 amendment 2.
// Existing inRepo helpers retain all scratch repositories under the OS temp directory.
const file = "src/a.ts";
const MIB = 1 << 20;
/** `g` with one body value, then a block comment of `bytes` bytes that belongs to no symbol. */
const source = (value: number, bytes: number) => `/**\n * owns: [[x-g]]\n */\nexport function g() {\n  return ${value};\n}\n/* ${"x".repeat(bytes)} */\n`;
const head = (dir: string) => git(dir, "rev-parse", "HEAD").trim();
const short = (...shas: string[]) => shas.map((sha) => sha.slice(0, 7)).sort();
/** `memod graph --history` with room for a large read; the shared `command` helper stops at 15 s. */
function historyGraph(dir: string): Graph {
  const r = spawnSync(process.execPath, [path.resolve(import.meta.dirname, "../src/main.ts"), "graph", "--history"], { cwd: dir, encoding: "utf8", timeout: 120_000, maxBuffer: 1 << 28 });
  assert.ifError(r.error);
  assert.equal(r.status, 0, r.stderr.slice(-2000));
  assert.equal(r.stderr, "");
  return JSON.parse(r.stdout);
}

describe("the history read of a file whose versions are large, through the real CLI", () => {
  it("G238: a merge of 300 parents that share one 4 MiB version reads, though the versions named pass 1 GiB", () => inRepo({ [file]: source(1, 4 * MIB) }, (dir) => {
    const root = head(dir);
    const parents = 300;
    const now = Math.floor(Date.now() / 1000);
    // 300 commits on the root, each adding one file that memod does not index, so each holds the root's version of src/a.ts.
    let stream = "";
    for (let k = 1; k <= parents; k++) stream += `commit refs/heads/side-${k}\ncommitter t <t@t> ${now + k} +0000\ndata <<EOT\nside ${k}\nEOT\nfrom ${root}\nM 100644 inline side/${k}.txt\ndata <<EOT\n${k}\nEOT\n\n`;
    const imported = spawnSync("git", ["fast-import", "--quiet"], { cwd: dir, input: stream, encoding: "utf8" });
    assert.equal(imported.status, 0, imported.stderr);
    const sides = Array.from({ length: parents }, (_, k) => git(dir, "rev-parse", `refs/heads/side-${k + 1}`).trim());
    // The merge changes g's body, so its version of the file differs from the version of every parent.
    write(dir, { [file]: source(2, 4 * MIB) });
    git(dir, "add", "-A");
    const tree = git(dir, "write-tree").trim();
    const merged = git(dir, "commit-tree", tree, ...sides.flatMap((p) => ["-p", p]), "-m", "merge 300 sides").trim();
    git(dir, "reset", "-q", "--hard", merged);
    // Verify this fixture has the shape: 300 parents, each with the root's blob for the file, and a merge blob that differs.
    assert.equal(git(dir, "show", "-s", "--format=%P", merged).trim().split(" ").length, parents);
    const rootBlob = git(dir, "rev-parse", `${root}:${file}`).trim();
    for (const p of [sides[0]!, sides[parents - 1]!]) assert.equal(git(dir, "rev-parse", `${p}:${file}`).trim(), rootBlob);
    assert.notEqual(git(dir, "rev-parse", `${merged}:${file}`).trim(), rootBlob);
    assert.ok(Number(git(dir, "cat-file", "-s", rootBlob).trim()) * (parents + 2) > 1 << 30, "the versions named by the root and the merge pass 1 GiB");
    const full = historyGraph(dir);
    assert.deepEqual(changed(full, merged), symbolChanges(file, "g"));
    assert.deepEqual(changed(full, root), symbolChanges(file, "g"));
    assert.deepEqual(changed(full, sides[0]!), []);
    assert.deepEqual(selected(dir, `${file}:g`), short(root, merged));
  }));
});
