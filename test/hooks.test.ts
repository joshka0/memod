import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { git, makeRepo, write } from "./support.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const POST_EDIT = path.join(ROOT, "hooks/claude-post-edit.ts");
const PRE_COMMIT = path.join(ROOT, "hooks/pre-commit");

function postEdit(stdin: string) {
  const r = spawnSync("node", [POST_EDIT], {
    input: stdin,
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PROJECT_DIR: ROOT },
    cwd: os.tmpdir(),
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** Writes `text` to a uniquely named .ts file under the memod repo's src, runs `fn`, and removes it. */
function withTempSource<T>(text: string, fn: (file: string) => T, ext = "ts"): T {
  const file = path.join(ROOT, "src", `zz-hooktest-${process.pid}-${Date.now()}.${ext}`);
  fs.writeFileSync(file, text);
  try {
    return fn(file);
  } finally {
    fs.rmSync(file, { force: true });
  }
}

const BROKEN = "/**\n * owns: not-a-topic\n */\nexport function f() {}\n";
const CLEAN = "/**\n * owns: [[zz-hooktest-clean]]\n */\nexport function f() {}\n";
const input = (file_path?: string) => JSON.stringify({ tool_input: file_path === undefined ? {} : { file_path } });

describe("hooks/claude-post-edit.ts", () => {
  it("post: a .ts file with findings prints a PostToolUse additionalContext containing the findings and exits 0", () => {
    withTempSource(BROKEN, (file) => {
      const r = postEdit(input(file));
      assert.equal(r.status, 0, r.stderr);
      const out = JSON.parse(r.stdout);
      assert.equal(out.hookSpecificOutput.hookEventName, "PostToolUse");
      assert.match(out.hookSpecificOutput.additionalContext, /malformed-tag/);
      assert.ok(out.hookSpecificOutput.additionalContext.includes(path.basename(file)));
    });
  });

  for (const [ext, body] of [
    ["tsx", BROKEN.replace("f() {}", "f() { return <div />; }")],
    ["js", BROKEN],
    ["mjs", BROKEN],
  ] as const)
    it(`post: a .${ext} file with findings prints additionalContext too`, () => {
      withTempSource(body, (file) => {
        const r = postEdit(input(file));
        assert.equal(r.status, 0, r.stderr);
        assert.match(JSON.parse(r.stdout).hookSpecificOutput.additionalContext, /malformed-tag/);
      }, ext);
    });

  it("post: a clean .ts file prints nothing and exits 0", () => {
    withTempSource(CLEAN, (file) => {
      const r = postEdit(input(file));
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout, "");
    });
  });

  it("post: a non-.ts path prints nothing and exits 0, even when it holds a broken tag", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "memod-hook-"));
    try {
      const file = path.join(dir, "notes.md");
      fs.writeFileSync(file, BROKEN);
      const r = postEdit(input(file));
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout, "");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("post: a missing file_path prints nothing and exits 0", () => {
    const r = postEdit(input());
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "");
  });

  it("post: a .ts path that does not exist prints nothing and exits 0", () => {
    const r = postEdit(input(path.join(ROOT, "src", "zz-hooktest-does-not-exist.ts")));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "");
  });

  it("post: the hook always exits 0 (advisory), even when stdin is not JSON", () => {
    const r = postEdit("not json");
    assert.equal(r.status, 0, r.stderr);
  });
});

describe("hooks/pre-commit", () => {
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
  const run = (dir: string) => spawnSync("sh", [PRE_COMMIT], { cwd: dir, encoding: "utf8" });

  it("post: blocks the commit (non-zero) when a staged .ts file has a finding, and says which", () => {
    const repo = fixture({ "src/zz-new.ts": BROKEN });
    try {
      git(repo.dir, "add", "src/zz-new.ts");
      const r = run(repo.dir);
      assert.notEqual(r.status, 0);
      assert.match(`${r.stdout}${r.stderr}`, /zz-new\.ts/);
      assert.match(`${r.stdout}${r.stderr}`, /malformed-tag/);
    } finally {
      repo.cleanup();
    }
  });

  it("post: passes (exit 0) when the staged .ts files are clean", () => {
    const repo = fixture({ "src/zz-new.ts": CLEAN });
    try {
      git(repo.dir, "add", "src/zz-new.ts");
      assert.equal(run(repo.dir).status, 0);
    } finally {
      repo.cleanup();
    }
  });

  it("post: ignores a finding in a file that is not staged", () => {
    const repo = fixture({ "src/zz-broken.ts": BROKEN, "src/zz-clean.ts": CLEAN });
    try {
      git(repo.dir, "add", "src/zz-clean.ts");
      assert.equal(run(repo.dir).status, 0);
    } finally {
      repo.cleanup();
    }
  });

  it("post: ignores a staged non-.ts file", () => {
    const repo = fixture({ "docs/notes.md": BROKEN });
    try {
      git(repo.dir, "add", "docs/notes.md");
      assert.equal(run(repo.dir).status, 0);
    } finally {
      repo.cleanup();
    }
  });
});
