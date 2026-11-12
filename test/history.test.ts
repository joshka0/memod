import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { extractRecords } from "../src/extract.pure.ts";
import { formatTag, tagTimeline, type Version } from "../src/history.pure.ts";
import type { MemoRef, Tag, TopicSlug } from "../src/types.ts";
import { commitAll, git, makeRepo, memodEnv, write } from "./support.ts";

const owner = (t: string) => `/**\n * owns: [[${t}]]\n */\n`;
const fn = (name: string, topic: string, body = "") => `${owner(topic)}export function ${name}() {${body}}\n`;
const HEADER = (module: string) => `/**\n * module: [[${module}]]\n * boundary: pure\n * imports: ./a.ts, ./b.ts\n */\n`;

let n = 0;
const ver = (source: string, parent?: Version): Version => ({
  parents: parent ? [parent.records] : [],
  sha: `sha${++n}`,
  date: "2026-11-09",
  subject: `v${n}`,
  records: extractRecords("src/a.ts", source),
});

describe("tagTimeline: tag changes", () => {
  it("post: the first version's tags all count as added", () => {
    const v1 = ver(fn("a", "x-t-one") + fn("b", "x-t-two"));
    const out = tagTimeline([v1]);
    assert.deepEqual(out.map((c) => [c.symbol, c.added, c.removed]).sort(), [
      ["a", ["owns: [[x-t-one]]"], []],
      ["b", ["owns: [[x-t-two]]"], []],
    ]);
  });

  it("post: an added tag, a removed tag and a changed tag are each reported; equal tags report nothing", () => {
    const base = `/**\n * owns: [[x-t-one]]\n * post: keeps A\n */\nexport function a() {}\n`;
    const v1 = ver(base);
    const same = ver(base.replace("keeps A", "keeps A") + "\n// code only\n", v1);
    assert.deepEqual(tagTimeline([v1, same]).map((c) => c.version), [v1], "equal tags: no change in v2");

    const reordered = ver(`/**\n * post: keeps A\n * owns: [[x-t-one]]\n */\nexport function a() {}\n`, v1);
    assert.deepEqual(tagTimeline([v1, reordered]).map((c) => c.version), [v1], "reordering is not a change");

    const added = ver(base.replace(" */", " * post: and B\n */"), v1);
    const removed = ver(`/**\n * owns: [[x-t-one]]\n */\nexport function a() {}\n`, added);
    const changed = ver(base.replace("keeps A", "keeps C"), removed);
    const out = tagTimeline([v1, added, removed, changed]);
    const of = (v: Version) => out.filter((c) => c.version === v);
    assert.deepEqual(of(added).map((c) => [c.added, c.removed]), [[["post: and B"], []]]);
    assert.deepEqual(of(removed).map((c) => [c.added, c.removed]), [[[], ["post: keeps A", "post: and B"]]]);
    assert.deepEqual(of(changed).map((c) => [c.added, c.removed]), [[["post: keeps C"], []]]);
  });

  it("post: a changed tag shows as the new text added and the old text removed", () => {
    const v1 = ver(`/**\n * owns: [[x-t-one]]\n * post: old\n */\nexport function a() {}\n`);
    const v2 = ver(`/**\n * owns: [[x-t-one]]\n * post: new\n */\nexport function a() {}\n`, v1);
    const c = tagTimeline([v1, v2]).filter((x) => x.version === v2);
    assert.equal(c.length, 1);
    assert.deepEqual([c[0]!.added, c[0]!.removed], [["post: new"], ["post: old"]]);
  });

  it("post: header tags (module, boundary, imports) are reported under (file)", () => {
    const v1 = ver(HEADER("x-mod") + fn("a", "x-t-one"));
    const out = tagTimeline([v1]).filter((c) => c.symbol === "(file)");
    assert.equal(out.length, 1);
    assert.deepEqual([...out[0]!.added].sort(), ["boundary: pure", "imports: ./a.ts, ./b.ts", "module: [[x-mod]]"]);
    const v2 = ver(HEADER("x-mod2") + fn("a", "x-t-one"), v1);
    const c2 = tagTimeline([v1, v2]).filter((c) => c.version === v2);
    assert.deepEqual(c2.map((c) => [c.symbol, c.added, c.removed]), [["(file)", ["module: [[x-mod2]]"], ["module: [[x-mod]]"]]]);
  });
});

describe("tagTimeline: renames and removals", () => {
  it("post: a symbol renamed while keeping an owns topic is linked with renamedFrom", () => {
    const v1 = ver(fn("oldName", "x-t-one"));
    const v2 = ver(fn("newName", "x-t-one"), v1);
    const out = tagTimeline([v1, v2]).filter((c) => c.version === v2);
    assert.equal(out.length, 1, JSON.stringify(out.map((c) => c.symbol)));
    assert.equal(out[0]!.symbol, "newName");
    assert.equal(out[0]!.renamedFrom, "oldName");
    assert.deepEqual([out[0]!.added, out[0]!.removed], [[], []], "no tag differs, so none is listed");
  });

  it("post: a rename that also changes a tag lists only the differing tags", () => {
    const v1 = ver(`/**\n * owns: [[x-t-one]]\n * post: old\n */\nexport function oldName() {}\n`);
    const v2 = ver(`/**\n * owns: [[x-t-one]]\n * post: new\n */\nexport function newName() {}\n`, v1);
    const c = tagTimeline([v1, v2]).find((x) => x.version === v2)!;
    assert.equal(c.renamedFrom, "oldName");
    assert.deepEqual([c.added, c.removed], [["post: new"], ["post: old"]]);
  });

  it("post: filtering by the new name keeps the changes made under the old name", () => {
    const v1 = ver(fn("oldName", "x-t-one"));
    const v2 = ver(`/**\n * owns: [[x-t-one]]\n * post: more\n */\nexport function oldName() {}\n`, v1);
    const v3 = ver(`/**\n * owns: [[x-t-one]]\n * post: more\n */\nexport function newName() {}\n`, v2);
    const v4 = ver(`/**\n * owns: [[x-t-one]]\n * post: even more\n */\nexport function newName() {}\n`, v3);
    const out = tagTimeline([v1, v2, v3, v4], "newName");
    assert.deepEqual(out.map((c) => [c.version, c.symbol]), [[v1, "oldName"], [v2, "oldName"], [v3, "newName"], [v4, "newName"]]);
  });

  it("post: filtering leaves out other symbols", () => {
    const v1 = ver(fn("a", "x-t-one") + fn("b", "x-t-two"));
    const v2 = ver(fn("a", "x-t-one") + `/**\n * owns: [[x-t-two]]\n * post: p\n */\nexport function b() {}\n`, v1);
    const out = tagTimeline([v1, v2], "a");
    assert.deepEqual(out.map((c) => c.symbol), ["a"]);
  });

  it("post: a symbol removed in a version shows its removed tags", () => {
    const v1 = ver(`/**\n * owns: [[x-t-one]]\n * post: p\n */\nexport function a() {}\n` + fn("b", "x-t-two"));
    const v2 = ver(fn("b", "x-t-two"), v1);
    const out = tagTimeline([v1, v2]).filter((c) => c.version === v2);
    assert.equal(out.length, 1);
    assert.equal(out[0]!.symbol, "a");
    assert.deepEqual([...out[0]!.removed].sort(), ["owns: [[x-t-one]]", "post: p"]);
    assert.deepEqual(out[0]!.added, []);
  });

  it("post: a symbol removed and later re-added under the same name keeps its earlier history", () => {
    const v1 = ver(fn("a", "x-t-one") + fn("keep", "x-t-keep"));
    const v2 = ver(fn("keep", "x-t-keep"), v1);
    const v3 = ver(fn("a", "x-t-one") + fn("keep", "x-t-keep"), v2);
    const out = tagTimeline([v1, v2, v3], "a");
    assert.deepEqual(out.map((c) => c.version), [v1, v2, v3]);
    assert.deepEqual(out.map((c) => c.symbol), ["a", "a", "a"]);
  });
});

describe("formatTag", () => {
  const t = (x: object) => x as Tag;
  it("post: prints each Tag kind as written in a comment", () => {
    assert.equal(formatTag(t({ kind: "owns", topic: "x-t-one" as TopicSlug })), "owns: [[x-t-one]]");
    assert.equal(formatTag(t({ kind: "module", topic: "x-m" as TopicSlug })), "module: [[x-m]]");
    assert.equal(formatTag(t({ kind: "boundary", pure: true })), "boundary: pure");
    assert.equal(formatTag(t({ kind: "boundary", pure: false })), "boundary: io");
    assert.equal(formatTag(t({ kind: "imports", specifiers: ["./a.ts", "./b.ts"] })), "imports: ./a.ts, ./b.ts");
    assert.equal(formatTag(t({ kind: "decided", what: "use X", because: "Y is slow" })), "decided: use X because Y is slow");
    assert.equal(formatTag(t({ kind: "premise", ref: "12+1" as MemoRef })), "premise: 12+1");
    assert.equal(formatTag(t({ kind: "pre", text: "n > 0" })), "pre: n > 0");
    assert.equal(formatTag(t({ kind: "post", text: "returns n" })), "post: returns n");
  });

  it("post: empty imports print (none)", () => {
    assert.equal(formatTag(t({ kind: "imports", specifiers: [] })), "imports: (none)");
  });
});

// ---- end to end ----

const MOD = (aBody: string, bBody: string, bTopic = "x-two-b") => fn("a", "x-one-a", aBody) + fn("b", bTopic, bBody);

function history(dir: string, target: string, env: Record<string, string> = {}) {
  return memodEnv(dir, env, "history", target);
}

/** Commit subjects in the order they appear in the output. */
function order(stdout: string, subjects: string[]): string[] {
  return subjects.map((s) => [stdout.indexOf(s), s] as const).filter(([i]) => i >= 0).sort((a, b) => a[0] - b[0]).map(([, s]) => s);
}

/** A fake `mem` first on PATH. It logs the last argument of each call. */
function fakeMem(script: (log: string) => string): { env: Record<string, string>; calls: () => string[]; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "memod-fakemem-"));
  const log = path.join(dir, "calls.log");
  fs.writeFileSync(path.join(dir, "mem"), `#!/bin/sh\nfor a; do q=$a; done\necho "$q" >> "${log}"\n${script(log)}\n`, { mode: 0o755 });
  return {
    env: { PATH: `${dir}:${process.env.PATH}` },
    calls: () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter((l) => l !== "") : []),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

function scenario() {
  const repo = makeRepo({ "src/mod.ts": MOD("", "") });
  const shas: string[] = [];
  const step = (msg: string, text: string) => {
    write(repo.dir, { "src/mod.ts": text });
    shas.push(commitAll(repo.dir, msg).slice(0, 7));
  };
  const first = git(repo.dir, "rev-parse", "--short=7", "HEAD").trim();
  shas.push(first);
  step("change a body", MOD(" return 1;", ""));
  step("change b body", MOD(" return 1;", " return 2;"));
  step("retag b", MOD(" return 1;", " return 2;", "x-two-bee"));
  return { repo, shas };
}

describe("memod history: end to end", () => {
  it("post: a file target lists each commit that changed the file, oldest first, with its subject", () => {
    const { repo } = scenario();
    try {
      write(repo.dir, { "src/other.ts": fn("o", "x-other-o") });
      commitAll(repo.dir, "unrelated commit");
      const r = history(repo.dir, "src/mod.ts");
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(order(r.stdout, ["initial", "change a body", "change b body", "retag b"]), ["initial", "change a body", "change b body", "retag b"], r.stdout);
      assert.doesNotMatch(r.stdout, /unrelated commit/);
      assert.match(r.stdout, /b {2}- owns: \[\[x-two-b\]\]/);
      assert.match(r.stdout, /b {2}\+ owns: \[\[x-two-bee\]\]/);
    } finally {
      repo.cleanup();
    }
  });

  it("post: a symbol target lists the commits that changed the symbol's code or tags, not others", () => {
    const { repo } = scenario();
    try {
      const r = history(repo.dir, "src/mod.ts:b");
      assert.equal(r.status, 0, r.stderr);
      assert.doesNotMatch(r.stdout, /change a body/, r.stdout);
      assert.deepEqual(order(r.stdout, ["initial", "change b body", "retag b"]), ["initial", "change b body", "retag b"], r.stdout);
    } finally {
      repo.cleanup();
    }
  });

  it("post: a symbol target lists a commit that changed only the symbol's tags", () => {
    const { repo } = scenario();
    try {
      write(repo.dir, { "src/mod.ts": MOD(" return 1;", " return 2;", "x-two-bee").replace("export function b", "export function b").replace(`${owner("x-two-bee")}`, `/**\n * owns: [[x-two-bee]]\n * post: returns 2\n */\n`) });
      commitAll(repo.dir, "tag only");
      const r = history(repo.dir, "src/mod.ts:b");
      assert.match(r.stdout, /tag only/, r.stdout);
      assert.match(r.stdout, /b {2}\+ post: returns 2/);
    } finally {
      repo.cleanup();
    }
  });

  it("post: a file renamed with git mv keeps its earlier commits", () => {
    const { repo } = scenario();
    try {
      git(repo.dir, "mv", "src/mod.ts", "src/moved.ts");
      commitAll(repo.dir, "rename it");
      const r = history(repo.dir, "src/moved.ts");
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(order(r.stdout, ["initial", "change a body", "change b body", "retag b", "rename it"]).slice(0, 4), ["initial", "change a body", "change b body", "retag b"], r.stdout);
    } finally {
      repo.cleanup();
    }
  });

  it("post: uncommitted edits appear as a worktree version, last", () => {
    const { repo } = scenario();
    try {
      write(repo.dir, { "src/mod.ts": MOD(" return 1;", " return 2;", "x-two-bee") + fn("c", "x-three-c") });
      const r = history(repo.dir, "src/mod.ts");
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /now worktree uncommitted edits/);
      assert.ok(r.stdout.lastIndexOf("worktree") > r.stdout.indexOf("retag b"));
      assert.match(r.stdout, /c {2}\+ owns: \[\[x-three-c\]\]/);
    } finally {
      repo.cleanup();
    }
  });

  it("post: a commit subject with quotes, pipes, backslashes and non-ASCII does not break parsing", () => {
    const { repo } = scenario();
    try {
      const subject = `fix "b" | 'c' \\ $(touch pwned) \`x\` é日本 :: %H %x00`;
      write(repo.dir, { "src/mod.ts": MOD(" return 9;", " return 2;", "x-two-bee") });
      commitAll(repo.dir, subject);
      const r = history(repo.dir, "src/mod.ts");
      assert.equal(r.status, 0, r.stderr);
      assert.ok(r.stdout.includes(subject), r.stdout);
      assert.ok(!fs.existsSync(path.join(repo.dir, "pwned")));
      assert.deepEqual(order(r.stdout, ["initial", "change a body", "change b body", "retag b", subject]).length, 5);
    } finally {
      repo.cleanup();
    }
  });

  it("post: a commit subject that holds a control character (\\x01) does not drop or split commits", () => {
    const { repo } = scenario();
    try {
      write(repo.dir, { "src/mod.ts": MOD(" return 9;", " return 2;", "x-two-bee") });
      write(repo.dir, { "msg.txt": "odd \x01 subject\n" });
      git(repo.dir, "add", "-A");
      git(repo.dir, "commit", "-q", "-F", "msg.txt");
      const r = history(repo.dir, "src/mod.ts");
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(order(r.stdout, ["initial", "change a body", "change b body", "retag b"]).length, 4, r.stdout);
      assert.match(r.stdout, /odd/);
    } finally {
      repo.cleanup();
    }
  });

  it("post: a path with spaces works", () => {
    const repo = makeRepo({ "src/my file.ts": fn("a", "x-one-a") });
    try {
      write(repo.dir, { "src/my file.ts": fn("a", "x-one-a", " return 1;") + fn("b", "x-two-b") });
      commitAll(repo.dir, "second");
      const r = history(repo.dir, "src/my file.ts");
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(order(r.stdout, ["initial", "second"]), ["initial", "second"], r.stdout);
      assert.match(r.stdout, /b {2}\+ owns: \[\[x-two-b\]\]/);
    } finally {
      repo.cleanup();
    }
  });

  it("post: a path with non-ASCII characters works", () => {
    const repo = makeRepo({ "src/héllo.ts": fn("a", "x-one-a") });
    try {
      write(repo.dir, { "src/héllo.ts": fn("a", "x-one-a") + fn("b", "x-two-b") });
      commitAll(repo.dir, "second");
      const r = history(repo.dir, "src/héllo.ts");
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(order(r.stdout, ["initial", "second"]), ["initial", "second"], r.stdout);
    } finally {
      repo.cleanup();
    }
  });

  it("post: a symbol name git cannot find with -L still prints its tag timeline", () => {
    const { repo } = scenario();
    try {
      write(repo.dir, { "src/mod.ts": MOD(" return 1;", " return 2;", "x-two-bee") + `/**\n * owns: [[x-weird]]\n */\nexport const weird = 1;\n` });
      commitAll(repo.dir, "add weird");
      const r = history(repo.dir, "src/mod.ts:weird");
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /add weird/, r.stdout);
      assert.match(r.stdout, /weird {2}\+ owns: \[\[x-weird\]\]/);
      const missing = history(repo.dir, "src/mod.ts:nope(");
      assert.equal(missing.status, 0, missing.stderr);
    } finally {
      repo.cleanup();
    }
  });
});

describe("memod history: fleet memory", () => {
  it("post: a missing mem leaves history exiting 0", () => {
    const { repo } = scenario();
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "memod-nomem-"));
    try {
      const r = spawnSync(process.execPath, [path.resolve(import.meta.dirname, "../src/main.ts"), "history", "src/mod.ts"], {
        cwd: repo.dir,
        encoding: "utf8",
        env: { ...process.env, PATH: `/usr/bin:/bin:${path.dirname(process.execPath)}` },
      });
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /retag b/);
    } finally {
      repo.cleanup();
      fs.rmSync(empty, { recursive: true, force: true });
    }
  });

  it("post: a failing mem prints one 'memos: stopped reading' line and no more calls are made", () => {
    const { repo } = scenario();
    const mem = fakeMem(() => `echo "boom: no fleet memory" >&2\nexit 1`);
    try {
      const r = history(repo.dir, "src/mod.ts", mem.env);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout.split("\n").filter((l) => l.includes("memos: stopped reading")).length, 1, r.stdout);
      assert.match(r.stdout, /memos: stopped reading \(boom: no fleet memory\)/);
      assert.equal(mem.calls().length, 1, "no calls after the first failure");
      assert.match(r.stdout, /retag b/);
    } finally {
      mem.cleanup();
      repo.cleanup();
    }
  });

  it("post: a working mem's lines print under the commit whose short sha was asked for, and only there", () => {
    const { repo, shas } = scenario();
    const target = shas[2]!;
    const mem = fakeMem(() => `if [ "$q" = "${target}" ]; then echo "123+1|.|2026-11-09|text for $q"; echo "not a memo line"; fi`);
    try {
      const r = history(repo.dir, "src/mod.ts", mem.env);
      assert.equal(r.status, 0, r.stderr);
      assert.doesNotMatch(r.stdout, /stopped reading/);
      assert.deepEqual(mem.calls().sort(), [...shas].sort(), "one call per commit, by 7-char sha");
      const blocks = r.stdout.split("\n\n").filter((b) => /^\d{4}-\d\d-\d\d [0-9a-f]{7} /.test(b));
      assert.equal(blocks.length, 4);
      for (const b of blocks) {
        if (b.includes(` ${target} `)) assert.match(b, new RegExp(`memo 123\\+1\\|\\.\\|2026-11-09\\|text for ${target}`));
        else assert.doesNotMatch(b, /memo /);
      }
      assert.doesNotMatch(r.stdout, /not a memo line/);
    } finally {
      mem.cleanup();
      repo.cleanup();
    }
  });

  it("post: 'nothing matches' from mem is not a failure and calls continue", () => {
    const { repo, shas } = scenario();
    const mem = fakeMem(() => `echo "nothing matches $q" >&2\nexit 1`);
    try {
      const r = history(repo.dir, "src/mod.ts", mem.env);
      assert.equal(r.status, 0, r.stderr);
      assert.doesNotMatch(r.stdout, /stopped reading/);
      assert.equal(mem.calls().length, shas.length);
    } finally {
      mem.cleanup();
      repo.cleanup();
    }
  });
});
