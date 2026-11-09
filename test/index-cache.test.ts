import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { commitAll, git, makeRepo, memod, write } from "./support.ts";

const owner = (t: string) => `/**\n * owns: [[${t}]]\n */\n`;
const fileA = `${owner("x-t-one")}export function a() {}\n`;
const dupB = `${owner("x-t-one")}export function b() {}\n`;
const okB = `${owner("x-t-two")}export function b() {}\n`; // same byte length as dupB
const BASE = { "src/a.ts": fileA, "src/b.ts": dupB };

const cachePath = (dir: string) => path.join(git(dir, "rev-parse", "--absolute-git-dir").trim(), "memod", "index-cache.json");
const lint = (dir: string, ...args: string[]) => {
  const r = memod(dir, "lint", ...args);
  assert.ok(r.status === 0 || r.status === 1, r.stderr);
  return r.stdout;
};
/** Lint output with a cache, then (cache deleted) without; they must agree. */
function same(dir: string, why: string, ...args: string[]): string {
  const cached = lint(dir, ...args);
  fs.rmSync(cachePath(dir), { force: true });
  const fresh = lint(dir, ...args);
  assert.equal(cached, fresh, why);
  return fresh;
}
const readCache = (dir: string) => JSON.parse(fs.readFileSync(cachePath(dir), "utf8")) as { parser: string; entries: Record<string, unknown> };
const keys = (dir: string) => Object.keys(readCache(dir).entries);

describe("index cache", () => {
  it("post: a same-length edit of a committed file right after a lint is reparsed", () => {
    const repo = makeRepo(BASE);
    try {
      assert.match(lint(repo.dir), /duplicate-owner/);
      assert.ok(fs.existsSync(cachePath(repo.dir)));
      assert.equal(okB.length, dupB.length);
      write(repo.dir, { "src/b.ts": okB });
      assert.doesNotMatch(lint(repo.dir), /duplicate-owner/);
      write(repo.dir, { "src/b.ts": dupB });
      assert.match(lint(repo.dir), /duplicate-owner/);
    } finally {
      repo.cleanup();
    }
  });

  it("post: a staged change, then a further unstaged edit, is linted as the staged and then the worktree content", () => {
    const repo = makeRepo(BASE);
    try {
      lint(repo.dir);
      write(repo.dir, { "src/b.ts": okB });
      git(repo.dir, "add", "src/b.ts");
      assert.doesNotMatch(lint(repo.dir), /duplicate-owner/);
      write(repo.dir, { "src/b.ts": dupB });
      assert.match(lint(repo.dir), /duplicate-owner/);
      same(repo.dir, "staged-vs-worktree differential");
      // staged dup, worktree fixed
      git(repo.dir, "add", "src/b.ts");
      lint(repo.dir);
      write(repo.dir, { "src/b.ts": okB });
      assert.doesNotMatch(lint(repo.dir), /duplicate-owner/);
    } finally {
      repo.cleanup();
    }
  });

  it("post: edits to an untracked file are seen and the file never enters the cache", () => {
    const repo = makeRepo({ "src/a.ts": fileA });
    try {
      write(repo.dir, { "src/b.ts": dupB });
      assert.match(lint(repo.dir), /duplicate-owner/);
      assert.deepEqual(keys(repo.dir).filter((k) => k.startsWith("src/b.ts")), []);
      write(repo.dir, { "src/b.ts": okB });
      assert.doesNotMatch(lint(repo.dir), /duplicate-owner/);
      write(repo.dir, { "src/b.ts": dupB });
      assert.match(lint(repo.dir), /duplicate-owner/);
      assert.deepEqual(keys(repo.dir).filter((k) => k.startsWith("src/b.ts")), []);
    } finally {
      repo.cleanup();
    }
  });

  it("post: a cache with another parser value is ignored, whatever its entries hold", () => {
    const repo = makeRepo(BASE);
    try {
      const expected = lint(repo.dir);
      const c = readCache(repo.dir);
      const bogus = Object.fromEntries(Object.keys(c.entries).map((k) => [k, { file: { file: "zzz.ts" }, symbols: [], problems: [] }]));
      fs.writeFileSync(cachePath(repo.dir), JSON.stringify({ parser: "not-this-build", entries: bogus }));
      assert.equal(lint(repo.dir), expected);
      assert.equal(readCache(repo.dir).parser, c.parser, "cache is rewritten with the current parser");
    } finally {
      repo.cleanup();
    }
  });

  it("post: a corrupt, truncated or empty cache file is ignored and the next run writes a valid one", () => {
    const repo = makeRepo(BASE);
    try {
      const expected = lint(repo.dir);
      const good = fs.readFileSync(cachePath(repo.dir), "utf8");
      for (const bad of [good.slice(0, Math.floor(good.length / 2)), "", "{", "null", "[]", '{"parser":1}']) {
        fs.writeFileSync(cachePath(repo.dir), bad);
        assert.equal(lint(repo.dir), expected, `bad cache ${JSON.stringify(bad.slice(0, 20))}`);
        assert.equal(readCache(repo.dir).parser.length > 0, true);
        assert.ok(keys(repo.dir).length >= 2);
      }
    } finally {
      repo.cleanup();
    }
  });

  it("post: a tracked file deleted from the worktree does not crash lint and its records leave the index", () => {
    const repo = makeRepo(BASE);
    try {
      assert.match(lint(repo.dir), /duplicate-owner/);
      fs.rmSync(path.join(repo.dir, "src/b.ts"));
      const r = memod(repo.dir, "lint");
      assert.equal(r.status, 0, r.stderr + r.stdout);
      assert.doesNotMatch(r.stdout, /duplicate-owner/);
      assert.deepEqual(keys(repo.dir).filter((k) => k.startsWith("src/b.ts")), []);
      same(repo.dir, "after delete");
      // restoring it brings the finding back
      git(repo.dir, "checkout", "--", "src/b.ts");
      assert.match(lint(repo.dir), /duplicate-owner/);
    } finally {
      repo.cleanup();
    }
  });

  it("post: lint run from a subdirectory sees a modified file there", () => {
    const repo = makeRepo({ "src/a.ts": fileA, "src/b.ts": dupB, "src/c.ts": `export function c() {}\n` });
    try {
      const sub = path.join(repo.dir, "src");
      assert.match(lint(sub), /duplicate-owner/);
      write(sub, { "b.ts": okB });
      assert.doesNotMatch(lint(sub), /duplicate-owner/);
      write(sub, { "b.ts": dupB });
      assert.match(lint(sub), /duplicate-owner/);
      same(sub, "subdirectory differential");
      same(repo.dir, "root after subdirectory run");
    } finally {
      repo.cleanup();
    }
  });

  it("post: with edits, commits, branch checkouts and stash, lint with the cache equals lint without it at every step", () => {
    const repo = makeRepo(BASE);
    const d = repo.dir;
    try {
      same(d, "initial");
      git(d, "checkout", "-q", "-b", "feat");
      write(d, { "src/b.ts": okB, "src/c.ts": `${owner("x-t-three")}export function c() {}\n` });
      same(d, "edit + untracked");
      commitAll(d, "feat");
      same(d, "committed");
      git(d, "checkout", "-q", "-");
      same(d, "back on default branch");
      git(d, "checkout", "-q", "feat");
      same(d, "feat again");
      write(d, { "src/a.ts": `${owner("x-t-two")}export function a() {}\n` });
      same(d, "worktree edit making new duplicate");
      git(d, "stash", "-q");
      same(d, "after stash");
      git(d, "stash", "pop", "-q");
      same(d, "after pop");
      git(d, "add", "-A");
      same(d, "staged");
      git(d, "stash", "-q");
      same(d, "stash of staged");
      git(d, "checkout", "-q", "-");
      same(d, "default branch again");
      git(d, "stash", "pop", "-q");
      same(d, "pop onto other branch");
    } finally {
      repo.cleanup();
    }
  });

  it("post: two worktrees of one clone each keep their own cache", () => {
    const repo = makeRepo(BASE);
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), "memod-wt-"));
    const wt = path.join(parent, "wt");
    try {
      git(repo.dir, "worktree", "add", "-q", "-b", "other", wt);
      write(wt, { "src/b.ts": okB });
      lint(repo.dir);
      assert.doesNotMatch(lint(wt), /duplicate-owner/);
      assert.match(lint(repo.dir), /duplicate-owner/);
      assert.ok(fs.existsSync(cachePath(repo.dir)));
      assert.ok(fs.existsSync(cachePath(wt)));
      assert.notEqual(cachePath(wt), cachePath(repo.dir));
      same(repo.dir, "main after other worktree ran");
      same(wt, "linked worktree");
    } finally {
      git(repo.dir, "worktree", "remove", "--force", wt);
      fs.rmSync(parent, { recursive: true, force: true });
      repo.cleanup();
    }
  });

  it("post: report and view neither read nor write the cache", () => {
    const repo = makeRepo(BASE);
    try {
      memod(repo.dir, "report");
      memod(repo.dir, "view", "src/a.ts", "src/b.ts");
      assert.equal(fs.existsSync(cachePath(repo.dir)), false);
      lint(repo.dir);
      const before = fs.readFileSync(cachePath(repo.dir), "utf8");
      const mtime = fs.statSync(cachePath(repo.dir)).mtimeMs;
      // a poisoned cache must not change report output
      const clean = memod(repo.dir, "report").stdout;
      const c = readCache(repo.dir);
      fs.writeFileSync(cachePath(repo.dir), JSON.stringify({ parser: c.parser, entries: Object.fromEntries(Object.keys(c.entries).map((k) => [k, { file: { file: "zzz.ts" }, symbols: [], problems: [] }])) }));
      const poisoned = fs.readFileSync(cachePath(repo.dir), "utf8");
      assert.equal(memod(repo.dir, "report").stdout, clean);
      memod(repo.dir, "view", "src/a.ts", "src/b.ts");
      assert.equal(fs.readFileSync(cachePath(repo.dir), "utf8"), poisoned);
      assert.notEqual(before, poisoned);
      void mtime;
    } finally {
      repo.cleanup();
    }
  });

  it("post: the same content at two paths gets records that name each path", () => {
    const repo = makeRepo({ "src/a.ts": fileA });
    try {
      lint(repo.dir);
      write(repo.dir, { "src/copy.ts": fileA });
      git(repo.dir, "add", "src/copy.ts");
      commitAll(repo.dir, "copy");
      for (let i = 0; i < 2; i++) {
        const out = lint(repo.dir);
        assert.match(out, /^src\/a\.ts:\d+ +duplicate-owner/m, out);
        assert.match(out, /^src\/copy\.ts:\d+ +duplicate-owner/m, out);
      }
      same(repo.dir, "copy differential");
    } finally {
      repo.cleanup();
    }
  });
});
