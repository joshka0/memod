import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { findings, git, makeRepo, memod, write } from "./support.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const MAIN = path.join(ROOT, "src/main.ts");

const zigHeader = (module: string, boundary: "pure" | "io", imports = "none") =>
  `//! module: [[${module}]]\n//! boundary: ${boundary}\n//! imports: ${imports}\n\n`;
const tsOwner = (topic: string) => `/**\n * owns: [[${topic}]]\n */\n`;
const zigOwner = (topic: string) => `/// owns: [[${topic}]]\n`;

describe("Z21: Zig import specifiers resolve against the importing file's folder", () => {
  const repo = makeRepo({
    "src/store.zig": `${zigOwner("x-zig-store")}pub fn put() void {}\n`,
    "src/sub/x.zig": `${zigOwner("x-zig-sub")}pub fn x() void {}\n`,
    "y.zig": `${zigOwner("x-zig-root")}pub fn y() void {}\n`,
    "src/main.zig":
      zigHeader("x-zig-main", "pure", "store.zig, sub/x.zig, ../y.zig, std, builtin") +
      [
        'const std = @import("std");',
        'const builtin = @import("builtin");',
        'const store = @import("store.zig");',
        'const x = @import("sub/x.zig");',
        'const y = @import("../y.zig");',
        "",
      ].join("\n"),
    // Control: the same imports, none listed. Proves the boundary rule runs on Zig files at all.
    "src/strict.zig": `${zigHeader("x-zig-strict", "pure")}const store = @import("store.zig");\nconst std = @import("std");\n`,
    // Z19: an unlisted import inside a function body.
    "src/hidden.zig": `${zigHeader("x-zig-hidden", "pure", "std")}pub fn run() void {\n    const s = @import("store.zig");\n    _ = s;\n}\n`,
    // importLinked: a.zig imports sub/b.zig; sub/e.zig imports ../f.zig; c and d are unrelated.
    "src/a.zig": `${zigOwner("x-zig-linked-down")}pub fn a() void {}\nconst b = @import("sub/b.zig");\n`,
    "src/sub/b.zig": `${zigOwner("x-zig-linked-down")}pub fn b() void {}\n`,
    "src/f.zig": `${zigOwner("x-zig-linked-up")}pub fn f() void {}\n`,
    "src/sub/e.zig": `${zigOwner("x-zig-linked-up")}pub fn e() void {}\nconst f = @import("../f.zig");\n`,
    "src/c.zig": `${zigOwner("x-zig-unlinked")}pub fn c() void {}\n`,
    "src/d.zig": `${zigOwner("x-zig-unlinked")}pub fn d() void {}\n`,
  });
  const lintOut = findings(memod(repo.dir, "lint").stdout);

  it("Z21: a pure file that lists store.zig, sub/x.zig, ../y.zig, std and builtin has no boundary-violation", () => {
    assert.deepEqual(lintOut.filter((f) => f.file === "src/main.zig"), []);
  });

  it("Z21/Z19: a pure file with no listed imports gets boundary-violation for each import at its line", () => {
    const v = lintOut.filter((f) => f.file === "src/strict.zig");
    assert.deepEqual(v.map((f) => [f.rule, f.line]), [["boundary-violation", 5], ["boundary-violation", 6]]);
  });

  it("Z19: an unlisted import inside a function body gets boundary-violation at its line", () => {
    const v = lintOut.filter((f) => f.file === "src/hidden.zig");
    assert.deepEqual(v.map((f) => [f.rule, f.line]), [["boundary-violation", 6]]);
  });

  it("Z21: files that import each other across folders are not duplicate owners", () => {
    const dups = lintOut.filter((f) => f.rule === "duplicate-owner").map((f) => f.file).sort();
    assert.ok(!dups.some((f) => /a\.zig|b\.zig|e\.zig|src\/f\.zig/.test(f)), dups.join(","));
  });

  it("Z21: unlinked owners of one topic are still duplicate owners (control)", () => {
    const dups = lintOut.filter((f) => f.rule === "duplicate-owner").map((f) => f.file).sort();
    assert.deepEqual(dups, ["src/c.zig", "src/d.zig"]);
  });

  it("Z21: view draws an edge for each resolved local import, and std and builtin stay packages", () => {
    const r = memod(repo.dir, "view", "Zig", "zig.json");
    assert.equal(r.status, 0, r.stderr);
    const c = JSON.parse(r.stdout) as {
      components: { id: string; type: string }[];
      connections: { from: string; to: string }[];
    };
    const edges = c.connections.filter((e) => e.from === "src-main-zig").map((e) => e.to).sort();
    assert.deepEqual(edges, ["pkg-builtin", "pkg-std", "src-store-zig", "src-sub-x-zig", "y-zig"]);
    for (const pkg of ["pkg-std", "pkg-builtin"]) assert.equal(c.components.find((n) => n.id === pkg)?.type, "external");
    assert.ok(c.connections.some((e) => e.from === "src-a-zig" && e.to === "src-sub-b-zig"));
    assert.ok(c.connections.some((e) => e.from === "src-sub-e-zig" && e.to === "src-f-zig"));
  });

  after(() => repo.cleanup());
});

describe("Z22/Z23: memod lint indexes .zig files", () => {
  it("Z22: tracked and untracked .zig files are indexed, and a finding prints as file:line  rule  message", () => {
    const repo = makeRepo({ "src/tracked.zig": "const a = 1;\n\n/// owns: nope\npub fn f() void {}\n" });
    try {
      write(repo.dir, { "lib/deep/untracked.zig": "/// Prose.\n/// boundary: maybe\npub fn g() void {}\n" });
      const r = memod(repo.dir, "lint");
      assert.equal(r.status, 1, r.stderr);
      const f = findings(r.stdout).filter((x) => x.rule === "malformed-tag");
      assert.deepEqual(f.map((x) => [x.file, x.line]), [["lib/deep/untracked.zig", 2], ["src/tracked.zig", 3]]);
      assert.match(r.stdout, /^lib\/deep\/untracked\.zig:2 {2}malformed-tag {2}\S/m);
    } finally {
      repo.cleanup();
    }
  });

  it("Z22: .zig and .ts findings appear together", () => {
    const repo = makeRepo({
      "src/a.ts": "/**\n * owns: nope\n */\nexport function a() {}\n",
      "src/b.zig": "/// owns: nope\npub fn b() void {}\n",
    });
    try {
      const f = findings(memod(repo.dir, "lint").stdout);
      assert.deepEqual(f.map((x) => x.file), ["src/a.ts", "src/b.zig"]);
    } finally {
      repo.cleanup();
    }
  });

  it("Z22: clean .zig files give exit 0 and no finding", () => {
    const repo = makeRepo({ "src/a.zig": `${zigOwner("x-zig-clean")}pub fn a() void {}\n` });
    try {
      const r = memod(repo.dir, "lint");
      assert.equal(r.status, 0, r.stdout);
      assert.equal(r.stdout, "");
    } finally {
      repo.cleanup();
    }
  });

  it("Z22: an untagged export in a changed pure .zig file is reported, and a private one is not", () => {
    const repo = makeRepo({});
    try {
      write(repo.dir, { "src/p.zig": `${zigHeader("x-zig-p", "pure")}pub fn open() void {}\nfn hidden() void {}\n` });
      const f = findings(memod(repo.dir, "lint").stdout).filter((x) => x.rule === "untagged-export");
      assert.deepEqual(f.map((x) => [x.file, x.line]), [["src/p.zig", 5]]);
    } finally {
      repo.cleanup();
    }
  });

  it("Z23: a .ts file and a .zig file that own one topic and do not import each other are duplicate owners on both", () => {
    const repo = makeRepo({
      "src/session.ts": `${tsOwner("x-session-token")}export function issue() {}\n`,
      "native/session.zig": `${zigOwner("x-session-token")}pub fn issue() void {}\n`,
    });
    try {
      const r = memod(repo.dir, "lint");
      assert.equal(r.status, 1);
      const dups = findings(r.stdout).filter((f) => f.rule === "duplicate-owner");
      assert.deepEqual(dups.map((f) => f.file).sort(), ["native/session.zig", "src/session.ts"]);
    } finally {
      repo.cleanup();
    }
  });

  it("Z23: owners of different topics in a .ts and a .zig file are not duplicates", () => {
    const repo = makeRepo({
      "src/session.ts": `${tsOwner("x-session-token")}export function issue() {}\n`,
      "native/other.zig": `${zigOwner("x-session-cache")}pub fn issue() void {}\n`,
    });
    try {
      assert.equal(memod(repo.dir, "lint").status, 0);
    } finally {
      repo.cleanup();
    }
  });

  it("Z24: lint on malformed Zig files exits 0 or 1 and prints nothing on stderr", () => {
    const repo = makeRepo({
      "src/open.zig": "pub fn f() void {\n  if (x) {\n",
      "src/close.zig": "}}}\npub fn g() void {}\n",
      "src/str.zig": 'const s = "abc\npub fn h() void {}\n',
      "src/empty.zig": "",
      "src/comments.zig": "// a\n/// b\n",
    });
    try {
      const r = memod(repo.dir, "lint");
      assert.ok(r.status === 0 || r.status === 1, `status ${r.status}: ${r.stderr}`);
      assert.equal(r.stderr, "");
    } finally {
      repo.cleanup();
    }
  });
});

describe("Z25: hooks", () => {
  const BROKEN = "/// owns: not-a-topic\npub fn f() void {}\n";
  const CLEAN = "/// owns: [[zz-hooktest-zig-clean]]\npub fn f() void {}\n";
  const input = (file_path: string) => JSON.stringify({ tool_input: { file_path } });
  /** The Claude project the edit hook runs in: a throwaway repo, so runs never reach memod's own event log. */
  const project = makeRepo({});
  after(() => project.cleanup());

  function postEdit(file: string) {
    const r = spawnSync("node", [MAIN, "hook", "claude"], {
      input: input(file),
      encoding: "utf8",
      env: { ...process.env, CLAUDE_PROJECT_DIR: project.dir },
      cwd: os.tmpdir(),
    });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  }

  /** Writes `text` to a uniquely named .zig file under the project's src, runs `fn`, and removes it. */
  function withTempZig<T>(text: string, fn: (file: string) => T): T {
    const file = path.join(project.dir, "src", `zz-hooktest-zig-${process.pid}-${Date.now()}.zig`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    try {
      return fn(file);
    } finally {
      fs.rmSync(file, { force: true });
    }
  }

  it("Z25: the edit hook advises on an edited .zig file with findings, and exits 0", () => {
    withTempZig(BROKEN, (file) => {
      const r = postEdit(file);
      assert.equal(r.status, 0, r.stderr);
      const out = JSON.parse(r.stdout);
      assert.equal(out.hookSpecificOutput.hookEventName, "PostToolUse");
      assert.match(out.hookSpecificOutput.additionalContext, /malformed-tag/);
      assert.ok(out.hookSpecificOutput.additionalContext.includes(path.basename(file)));
    });
  });

  it("Z25: the edit hook prints nothing for a clean .zig file", () => {
    withTempZig(CLEAN, (file) => {
      const r = postEdit(file);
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
  const run = (dir: string) => spawnSync("node", [MAIN, "hook", "pre-commit"], { cwd: dir, encoding: "utf8" });

  it("Z25: pre-commit blocks a commit when a staged .zig file has a finding, and says which", () => {
    const repo = fixture({ "native/zz-new.zig": BROKEN });
    try {
      git(repo.dir, "add", "native/zz-new.zig");
      const r = run(repo.dir);
      assert.notEqual(r.status, 0);
      assert.match(`${r.stdout}${r.stderr}`, /native\/zz-new\.zig:1 {2}malformed-tag/);
    } finally {
      repo.cleanup();
    }
  });

  it("Z25: pre-commit passes when the staged .zig files are clean", () => {
    const repo = fixture({ "native/zz-new.zig": CLEAN });
    try {
      git(repo.dir, "add", "native/zz-new.zig");
      assert.equal(run(repo.dir).status, 0);
    } finally {
      repo.cleanup();
    }
  });

  it("Z25: pre-commit ignores a broken .zig file that is not staged", () => {
    const repo = fixture({ "native/zz-broken.zig": BROKEN, "native/zz-clean.zig": CLEAN });
    try {
      git(repo.dir, "add", "native/zz-clean.zig");
      assert.equal(run(repo.dir).status, 0);
    } finally {
      repo.cleanup();
    }
  });
});
