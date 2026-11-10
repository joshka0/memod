import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { type LintEvent, previousFindings } from "../src/stats.pure.ts";
import type { Finding } from "../src/types.ts";
import { eventLogPath, git, makeRepo, memod, readEvents, write } from "./support.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const MAIN = path.join(ROOT, "src/main.ts");
const owner = (t: string, times = 1) => `/**\n${` * owns: [[${t}]]\n`.repeat(times)} */\n`;
const PAIR = {
  "src/a.ts": `${owner("x-t-one")}export function a() {}\n`,
  "src/b.ts": `${owner("x-t-one")}export function b() {}\n`,
};
const FIXED_B = `import { a } from "./a.ts";\n${owner("x-t-one")}export function b() { a(); }\n`;

const finding = (file: string): Finding => ({ rule: "duplicate-owner", file, line: 1, symbol: "f", topic: "x-t-one", message: "m" }) as Finding;
const event = (worktree: string, findings: Finding[], scope = ["b.ts"]): LintEvent => ({
  at: "2026-11-09T00:00:00Z",
  memodVersion: "t",
  worktree,
  scope,
  wholeRepo: true,
  durationMs: 1,
  findings,
  resolved: [],
  exports: 0,
  tagged: 0,
});

const gitDir = (dir: string) => path.join(dir, ".git");
const lockPath = (dir: string) => path.join(gitDir(dir), "memod", "lint.lock");

/** Adds a second worktree of `repo` in a fresh temp dir; returns its path and a cleanup that removes it. */
function addWorktree(repoDir: string): { dir: string; cleanup: () => void } {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "memod-wt-")), "wt");
  git(repoDir, "worktree", "add", "-q", "-b", "other", dir);
  return { dir, cleanup: () => fs.rmSync(path.dirname(dir), { recursive: true, force: true }) };
}

const resolvedCount = (dir: string) => readEvents(dir).reduce((n, e) => n + e.resolved.length, 0);

describe("previousFindings worktree isolation", () => {
  it("post: another worktree's later clean event does not hide this worktree's finding", () => {
    const events = [event("A", [finding("b.ts")]), event("B", [])];
    assert.deepEqual(previousFindings(events, ["b.ts"], "A", false), [finding("b.ts")]);
  });

  it("post: another worktree's finding is not returned for this worktree, and this worktree's later clean run wins", () => {
    const events = [event("A", [finding("b.ts")]), event("B", [finding("b.ts")]), event("A", [])];
    assert.deepEqual(previousFindings(events, ["b.ts"], "A", false), []);
    assert.deepEqual(previousFindings([event("B", [finding("b.ts")])], ["b.ts"], "A", false), []);
  });
});

describe("worktree log", () => {
  it("post: every logged event carries a non-empty worktree id, stable across runs of one worktree", () => {
    const repo = makeRepo(PAIR);
    try {
      memod(repo.dir, "lint");
      memod(repo.dir, "lint");
      const ids = readEvents(repo.dir).map((e) => (e as unknown as { worktree: unknown }).worktree);
      assert.equal(ids.length, 2);
      assert.equal(typeof ids[0], "string");
      assert.notEqual(ids[0], "");
      assert.equal(ids[0], ids[1]);
      const file = fs.readFileSync(path.join(gitDir(repo.dir), "memod", "worktree-id"), "utf8").trim();
      assert.equal(file, ids[0]);
    } finally {
      repo.cleanup();
    }
  });

  it("post: two worktrees of one clone log to one file with different worktree ids", () => {
    const repo = makeRepo(PAIR);
    const wt = addWorktree(repo.dir);
    try {
      memod(repo.dir, "lint");
      memod(wt.dir, "lint");
      memod(repo.dir, "lint");
      const ids = readEvents(repo.dir).map((e) => (e as unknown as { worktree: string }).worktree);
      assert.equal(ids.length, 3);
      assert.equal(ids[0], ids[2]);
      assert.notEqual(ids[0], ids[1]);
    } finally {
      wt.cleanup();
      repo.cleanup();
    }
  });

  it("post: a fix in one worktree is counted once when another unfixed worktree lints in between", () => {
    const repo = makeRepo(PAIR);
    const wt = addWorktree(repo.dir);
    try {
      assert.equal(memod(repo.dir, "lint").status, 1);
      write(repo.dir, { "src/b.ts": FIXED_B });
      assert.equal(memod(repo.dir, "lint").status, 0);
      const afterFix = resolvedCount(repo.dir);
      assert.ok(afterFix > 0);
      assert.ok(readEvents(repo.dir).at(-1)!.resolved.every((r) => r.rule === "duplicate-owner" && r.outcome === "reused"));
      assert.equal(memod(wt.dir, "lint").status, 1);
      assert.equal(resolvedCount(repo.dir), afterFix, "B's unfixed run must not add resolutions");
      assert.equal(memod(repo.dir, "lint").status, 0);
      assert.equal(resolvedCount(repo.dir), afterFix, "A's rerun must not count the fix again");
      const stats = memod(repo.dir, "stats").stdout;
      assert.match(stats, new RegExp(`duplicate-owner: raised 2, resolved reused ${afterFix}`));
    } finally {
      wt.cleanup();
      repo.cleanup();
    }
  });
});

describe("repeated tags", () => {
  it("post: the same owns tag repeated in one comment yields one duplicate-owner finding per symbol", () => {
    const repo = makeRepo({
      "src/a.ts": `${owner("x-t-one", 2)}export function a() {}\n`,
      "src/b.ts": `${owner("x-t-one")}export function b() {}\n`,
    });
    try {
      const r = memod(repo.dir, "lint");
      assert.equal(r.status, 1);
      const lines = r.stdout.split("\n").filter((l) => /duplicate-owner/.test(l));
      assert.equal(lines.filter((l) => l.startsWith("src/a.ts:")).length, 1, r.stdout);
      assert.equal(lines.filter((l) => l.startsWith("src/b.ts:")).length, 1, r.stdout);
      const logged = readEvents(repo.dir)[0]!.findings.filter((f) => f.rule === "duplicate-owner");
      assert.equal(logged.length, 2);
    } finally {
      repo.cleanup();
    }
  });

  it("post: the same owns tag repeated three times still yields one finding", () => {
    const repo = makeRepo({
      "src/a.ts": `${owner("x-t-one", 3)}export function a() {}\n`,
      "src/b.ts": `${owner("x-t-one", 3)}export function b() {}\n`,
    });
    try {
      memod(repo.dir, "lint");
      const logged = readEvents(repo.dir)[0]!.findings.filter((f) => f.rule === "duplicate-owner");
      assert.equal(logged.length, 2);
    } finally {
      repo.cleanup();
    }
  });
});

describe("lint lock", () => {
  it("post: a second lint run right after a run starts and logs at once", () => {
    const repo = makeRepo(PAIR);
    try {
      const t = Date.now();
      memod(repo.dir, "lint");
      const r = memod(repo.dir, "lint");
      assert.equal(r.status, 1);
      assert.equal(readEvents(repo.dir).length, 2);
      assert.ok(Date.now() - t < 20_000);
    } finally {
      repo.cleanup();
    }
  });

  it("post: a live exclusive holder makes lint wait; killing the holder with SIGKILL lets lint finish and log", async () => {
    const repo = makeRepo(PAIR);
    fs.mkdirSync(path.join(gitDir(repo.dir), "memod"), { recursive: true });
    const holderScript = `const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.argv[1]);
db.exec("BEGIN EXCLUSIVE");
console.log("ready");
setInterval(() => {}, 1000);`;
    const holder = spawn("node", ["-e", holderScript, path.join(gitDir(repo.dir), "memod", "lint-lock.db")], { stdio: ["ignore", "pipe", "ignore"] });
    try {
      await new Promise<void>((res, rej) => {
        holder.stdout.on("data", (d) => String(d).includes("ready") && res());
        holder.on("close", () => rej(new Error("holder exited early")));
      });
      const child = spawn("node", [MAIN, "lint"], { cwd: repo.dir, stdio: ["ignore", "ignore", "pipe"] });
      let stderr = "";
      child.stderr.on("data", (d) => (stderr += d));
      let done = false;
      const exited = new Promise<number | null>((res) => child.on("close", (c) => ((done = true), res(c))));
      await new Promise((r) => setTimeout(r, 1200));
      assert.equal(done, false, "lint must wait while a live process holds the lock");
      assert.equal(readEvents(repo.dir).length, 0);
      holder.kill("SIGKILL");
      assert.equal(await exited, 1);
      assert.equal(readEvents(repo.dir).length, 1);
      assert.doesNotMatch(stderr, /ExperimentalWarning|not logged/);
    } finally {
      holder.kill("SIGKILL");
      repo.cleanup();
    }
  });

  it("post: no run prints ExperimentalWarning on stderr", () => {
    const repo = makeRepo(PAIR);
    try {
      assert.doesNotMatch(memod(repo.dir, "lint").stderr, /ExperimentalWarning/);
      assert.doesNotMatch(memod(repo.dir, "stats").stderr, /ExperimentalWarning/);
    } finally {
      repo.cleanup();
    }
  });

  it("post: when the memod folder cannot be written, lint prints findings, exits 1 and says it is not logged on stderr", () => {
    const repo = makeRepo(PAIR);
    try {
      fs.writeFileSync(path.join(gitDir(repo.dir), "memod"), "not a directory");
      const r = memod(repo.dir, "lint");
      assert.equal(r.status, 1);
      assert.match(r.stdout, /duplicate-owner/);
      assert.match(r.stderr, /not logged/);
    } finally {
      repo.cleanup();
    }
  });
});

describe("hooks: source list and node_modules", () => {
  const BROKEN = "/**\n * owns: not-a-topic\n */\nexport function f() {}\n";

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

  for (const ext of ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"])
    it(`post: pre-commit blocks a staged .${ext} file with a broken tag`, () => {
      const repo = fixture({ [`src/zz-new.${ext}`]: BROKEN });
      try {
        git(repo.dir, "add", `src/zz-new.${ext}`);
        const r = spawnSync("node", [MAIN, "hook", "pre-commit"], { cwd: repo.dir, encoding: "utf8" });
        assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
        assert.match(r.stdout, /malformed-tag/);
      } finally {
        repo.cleanup();
      }
    });

  it("post: the claude hook skips a path containing /node_modules/ without output", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "memod-nm-"));
    try {
      const file = path.join(dir, "node_modules", "pkg", "x.ts");
      write(dir, { "node_modules/pkg/x.ts": BROKEN });
      const r = spawnSync("node", [MAIN, "hook", "claude"], {
        input: JSON.stringify({ tool_input: { file_path: file } }),
        encoding: "utf8",
        env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
        cwd: os.tmpdir(),
      });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout, "");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("events without a worktree id", () => {
  const old = (extra: object) => JSON.stringify({ at: "2026-11-08T00:00:00Z", memodVersion: "t", scope: ["src/a.ts", "src/b.ts"], wholeRepo: true, durationMs: 1, exports: 2, tagged: 2, ...extra }) + "\n";
  const dup = (file: string) => ({ rule: "duplicate-owner", file, line: 1, symbol: file.includes("a") ? "a" : "b", topic: "x-t-one", message: "m" });

  it("post: memod stats counts findings of old events as raised but not their resolved entries", () => {
    const repo = makeRepo(PAIR);
    try {
      const resolved = [{ rule: "duplicate-owner", file: "src/a.ts", symbol: "a", topic: "x-t-one", outcome: "reused" }];
      fs.mkdirSync(path.dirname(eventLogPath(repo.dir)), { recursive: true });
      fs.writeFileSync(eventLogPath(repo.dir), old({ findings: [dup("src/a.ts")], resolved }));
      const out = memod(repo.dir, "stats").stdout;
      assert.match(out, /duplicate-owner: raised 1$/m);
      assert.doesNotMatch(out, /resolved/);
    } finally {
      repo.cleanup();
    }
  });

  it("post: an old event is never used as previous findings", () => {
    const repo = makeRepo({ ...PAIR, "src/b.ts": FIXED_B });
    try {
      fs.mkdirSync(path.dirname(eventLogPath(repo.dir)), { recursive: true });
      fs.writeFileSync(eventLogPath(repo.dir), old({ findings: [dup("src/a.ts"), dup("src/b.ts")], resolved: [] }));
      assert.equal(memod(repo.dir, "lint").status, 0);
      const events = readEvents(repo.dir);
      assert.equal(events.length, 2);
      assert.deepEqual(events[1]!.resolved, []);
    } finally {
      repo.cleanup();
    }
  });
});

describe("worktree-id file", () => {
  for (const [name, content] of [["empty", ""], ["garbage", "not-an-id!\n"], ["wrong length", "abc123\n"]] as const)
    it(`post: a ${name} worktree-id is replaced by a 16-hex id on the next run, then stays stable`, () => {
      const repo = makeRepo(PAIR);
      try {
        const file = path.join(gitDir(repo.dir), "memod", "worktree-id");
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, content);
        memod(repo.dir, "lint");
        const id = fs.readFileSync(file, "utf8").trim();
        assert.match(id, /^[0-9a-f]{16}$/);
        memod(repo.dir, "lint");
        assert.equal(fs.readFileSync(file, "utf8").trim(), id);
        const ids = readEvents(repo.dir).map((e) => (e as unknown as { worktree: string }).worktree);
        assert.deepEqual(ids, [id, id]);
      } finally {
        repo.cleanup();
      }
    });
});
