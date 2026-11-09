import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { extractRecords } from "../src/extract.pure.ts";
import { formatTag } from "../src/history.pure.ts";
import type { MemoRef, Tag } from "../src/types.ts";
import { commitAll, findings, makeRepo, memod, memodEnv, readEvents, write } from "./support.ts";

const MEMOD = path.resolve(import.meta.dirname, "../src/main.ts");
const owner = (t: string) => `/**\n * owns: [[${t}]]\n */\n`;
const rules = (stdout: string) => findings(stdout).map((f) => `${f.file} ${f.rule}`);

describe("lint --only on unchanged files", () => {
  const files = {
    "src/a.ts": "export function a() {}\n",
    "src/b.ts": `${owner("x-chat-run-chat")}export function runChat() {}\n`,
    "src/c.ts": `export function c() {}\n${owner("x-chat-send-text")}export function sendText() {}\n`,
  };

  it("post: --only reports untagged-export and filler-topic in the named unchanged files, and nothing in other files", () => {
    const repo = makeRepo(files);
    try {
      const r = memod(repo.dir, "lint", "--only", "src/a.ts", "src/b.ts");
      assert.equal(r.status, 1, r.stdout + r.stderr);
      assert.deepEqual(rules(r.stdout).sort(), ["src/a.ts untagged-export", "src/b.ts filler-topic"]);
    } finally {
      repo.cleanup();
    }
  });

  it("post: without --only, unchanged files get neither untagged-export nor filler-topic", () => {
    const repo = makeRepo(files);
    try {
      const r = memod(repo.dir, "lint");
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.deepEqual(rules(r.stdout), []);
    } finally {
      repo.cleanup();
    }
  });
});

describe("types", () => {
  it("post: exported interfaces, type aliases and enums are indexed with typeOnly; non-exported ones are indexed but not exported", () => {
    const src = [
      "export interface I {}",
      "export type T = string;",
      "export enum E { A }",
      "interface Hidden {}",
      "type HiddenT = number;",
      "export function f() {}",
    ].join("\n");
    const { symbols } = extractRecords("a.ts", src);
    const by = Object.fromEntries(symbols.map((s) => [s.symbol, s]));
    for (const n of ["I", "T", "E"]) {
      assert.equal(by[n]?.exported, true, n);
      assert.equal(by[n]?.typeOnly, true, n);
    }
    for (const n of ["Hidden", "HiddenT"]) {
      assert.equal(by[n]?.exported, false, n);
      assert.equal(by[n]?.typeOnly, true, n);
    }
    assert.equal(by.f?.exported, true);
    assert.notEqual(by.f?.typeOnly, true);
  });

  it("post: export default of a class or function is still indexed as an exported value", () => {
    const a = extractRecords("a.ts", "export default class Foo {}\n").symbols;
    const b = extractRecords("b.ts", "export default function bar() {}\n").symbols;
    assert.deepEqual(a.map((s) => [s.symbol, s.exported, s.typeOnly === true]), [["Foo", true, false]]);
    assert.deepEqual(b.map((s) => [s.symbol, s.exported, s.typeOnly === true]), [["bar", true, false]]);
  });

  it("post: an owns tag on a type counts for duplicate-owner across unrelated files", () => {
    const repo = makeRepo({
      "src/a.ts": `${owner("x-shape-thing")}export interface Alpha {}\n`,
      "src/b.ts": `${owner("x-shape-thing")}export type Beta = string;\n`,
    });
    try {
      const r = memod(repo.dir, "lint");
      assert.equal(r.status, 1, r.stdout);
      assert.deepEqual(rules(r.stdout).sort(), ["src/a.ts duplicate-owner", "src/b.ts duplicate-owner"]);
    } finally {
      repo.cleanup();
    }
  });

  it("post: an owns tag on a type counts for filler-topic", () => {
    const repo = makeRepo({ "src/a.ts": "export function ok() {}\n" });
    try {
      write(repo.dir, { "src/m.ts": `${owner("x-chat-chat-opts")}export interface ChatOpts {}\n` });
      const r = memod(repo.dir, "lint");
      assert.match(r.stdout, /^src\/m\.ts:\d+ +filler-topic/m, r.stdout);
    } finally {
      repo.cleanup();
    }
  });

  it("post: an exported type with no owns tag raises no untagged-export, and types do not count in exports or tagged coverage", () => {
    const repo = makeRepo({ "src/a.ts": `${owner("x-cover-value")}export function a() {}\n` });
    try {
      write(repo.dir, {
        "src/t.ts": `export interface Plain {}\nexport type Alias = string;\nexport enum Kind { A }\n${owner("x-cover-shape")}export interface Tagged {}\n`,
      });
      const r = memod(repo.dir, "lint");
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.deepEqual(rules(r.stdout), []);
      const ev = readEvents(repo.dir);
      assert.equal(ev.length, 1);
      assert.equal(ev[0]!.exports, 1, "only the function counts");
      assert.equal(ev[0]!.tagged, 1);
    } finally {
      repo.cleanup();
    }
  });
});

describe("torn index", () => {
  const BASE = { "src/a.ts": "export function a() {}\n", "src/c.ts": `${owner("x-torn-cached")}export function c() {}\n` };
  const NEW = "export function changed() { return 1; }\n";

  function setup() {
    const repo = makeRepo(BASE);
    const aux = fs.mkdtempSync(path.join(os.tmpdir(), "memod-torn-"));
    const preload = path.join(aux, "preload.mjs");
    const log = path.join(aux, "fired.log");
    fs.writeFileSync(
      preload,
      `import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
const orig = fs.readFileSync;
let done = false;
fs.readFileSync = function (p, ...rest) {
  if (!done && typeof p === "string" && p.endsWith(process.env.TORN_TRIGGER)) {
    done = true;
    if (process.env.TORN_ACTION === "stage") spawnSync("git", ["add", process.env.TORN_TARGET]);
    else fs.writeFileSync(process.env.TORN_TARGET, process.env.TORN_TEXT);
    fs.appendFileSync(process.env.TORN_LOG, "fired\\n");
  }
  return orig.call(this, p, ...rest);
};
syncBuiltinESMExports();
`,
    );
    const torn = (trigger: string, target: string, action = "write") => {
      const r = spawnSync("node", ["--import", preload, MEMOD, "lint"], {
        cwd: repo.dir,
        encoding: "utf8",
        env: { ...process.env, TORN_TRIGGER: trigger, TORN_TARGET: target, TORN_TEXT: NEW, TORN_LOG: log, TORN_ACTION: action },
      });
      assert.ok(fs.existsSync(log) && fs.readFileSync(log, "utf8") === "fired\n", "preload fired exactly once");
      fs.rmSync(log);
      return r;
    };
    return { repo, torn, cleanup: () => { repo.cleanup(); fs.rmSync(aux, { recursive: true, force: true }); } };
  }

  it("post: a run with no change during reading is logged and does not say 'not logged'", () => {
    const { repo, cleanup } = setup();
    try {
      write(repo.dir, { "src/u.ts": "export function u() {}\n" });
      const r = memod(repo.dir, "lint");
      assert.equal(r.status, 1);
      assert.doesNotMatch(r.stderr, /not logged/);
      assert.equal(readEvents(repo.dir).length, 1);
    } finally {
      cleanup();
    }
  });

  for (const [name, trigger, target] of [
    ["a modified file read first changes an untracked file read later", "src/a.ts", "src/u.ts"],
    ["an untracked file read later triggers a change of an already-read modified file", "src/u.ts", "src/a.ts"],
  ] as const) {
    it(`post: ${name}: findings print, exit as usual, 'not logged' on stderr, no event appended`, () => {
      const { repo, torn, cleanup } = setup();
      try {
        write(repo.dir, { "src/a.ts": "export function a2() {}\n", "src/u.ts": "export function u() {}\n" });
        const r = torn(trigger, target);
        assert.equal(r.status, 1, r.stdout + r.stderr);
        assert.match(r.stdout, /untagged-export/);
        assert.match(r.stderr, /not logged/);
        assert.deepEqual(readEvents(repo.dir), []);
      } finally {
        cleanup();
      }
    });
  }

  it("post: a change to a file served from the index cache during reading is not logged", () => {
    const { repo, torn, cleanup } = setup();
    try {
      write(repo.dir, { "src/u.ts": "export function u() {}\n" });
      assert.equal(memod(repo.dir, "lint").stderr, "");
      assert.equal(readEvents(repo.dir).length, 1);
      const r = torn("src/u.ts", "src/c.ts");
      assert.equal(r.status, 1, r.stdout + r.stderr);
      assert.match(r.stdout, /untagged-export/);
      assert.match(r.stderr, /not logged/);
      assert.equal(readEvents(repo.dir).length, 1, "no event appended");
    } finally {
      cleanup();
    }
  });
});

describe("torn index, more changes", () => {
  const cacheOf = (dir: string) => path.join(dir, ".git", "memod", "index-cache.json");
  const bytes = (dir: string) => (fs.existsSync(cacheOf(dir)) ? fs.readFileSync(cacheOf(dir)) : undefined);

  function run(action: string, target: string, setupFiles: Record<string, string>, warm: boolean) {
    const repo = makeRepo({ "src/a.ts": "export function a() {}\n" });
    const aux = fs.mkdtempSync(path.join(os.tmpdir(), "memod-torn2-"));
    const preload = path.join(aux, "preload.mjs");
    const log = path.join(aux, "fired.log");
    try {
      fs.writeFileSync(
        preload,
        `import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
const orig = fs.readFileSync;
let done = false;
fs.readFileSync = function (p, ...rest) {
  if (!done && typeof p === "string" && p.endsWith(process.env.TORN_TRIGGER)) {
    done = true;
    if (process.env.TORN_ACTION === "stage") spawnSync("git", ["add", process.env.TORN_TARGET]);
    else fs.writeFileSync(process.env.TORN_TARGET, "export function made() {}\\n");
    fs.appendFileSync(process.env.TORN_LOG, "fired\\n");
  }
  return orig.call(this, p, ...rest);
};
syncBuiltinESMExports();
`,
      );
      write(repo.dir, setupFiles);
      let eventsBefore = 0;
      if (warm) {
        // a clean run first, so a cache and one event exist
        assert.doesNotMatch(memod(repo.dir, "lint").stderr, /not logged/);
        eventsBefore = readEvents(repo.dir).length;
      }
      const cacheBefore = bytes(repo.dir);
      const r = spawnSync("node", ["--import", preload, MEMOD, "lint"], {
        cwd: repo.dir,
        encoding: "utf8",
        env: { ...process.env, TORN_TRIGGER: "src/u.ts", TORN_TARGET: target, TORN_LOG: log, TORN_ACTION: action },
      });
      assert.ok(fs.existsSync(log), "preload fired");
      return { r, cacheBefore, cacheAfter: bytes(repo.dir), eventsBefore, events: readEvents(repo.dir).length };
    } finally {
      fs.rmSync(aux, { recursive: true, force: true });
      repo.cleanup();
    }
  }
  const U = { "src/u.ts": "export function u() {}\n" };

  it("post: a file staged with git add during the read makes the run not logged and leaves the cache absent", () => {
    const x = run("stage", "src/u.ts", U, false);
    assert.match(x.r.stdout, /untagged-export/);
    assert.match(x.r.stderr, /not logged/);
    assert.equal(x.events, 0);
    assert.equal(x.cacheAfter, undefined);
  });

  it("post: a new untracked source file created during the read makes the run not logged and leaves the cache absent", () => {
    const x = run("write", "src/new.ts", U, false);
    assert.match(x.r.stderr, /not logged/);
    assert.equal(x.events, 0);
    assert.equal(x.cacheAfter, undefined);
  });

  it("post: an unstable run leaves an existing cache byte for byte unchanged", () => {
    for (const [action, target] of [["stage", "src/u.ts"], ["write", "src/new.ts"], ["write", "src/a.ts"]] as const) {
      const x = run(action, target, U, true);
      assert.match(x.r.stderr, /not logged/, `${action} ${target}`);
      assert.equal(x.events, x.eventsBefore, `${action} ${target}`);
      assert.ok(x.cacheBefore !== undefined);
      assert.ok(x.cacheAfter !== undefined && x.cacheBefore.equals(x.cacheAfter), `${action} ${target}: cache changed`);
    }
  });
});

describe("stable runs", () => {
  it("post: a file rewritten to its committed content (stale git index stat data) does not make a quiet run unstable", () => {
    const base = `${owner("x-t-one")}export function a() {}\n`;
    const repo = makeRepo({ "src/a.ts": base });
    try {
      write(repo.dir, { "src/a.ts": `${base}export function loose() {}\n` });
      memod(repo.dir, "lint");
      write(repo.dir, { "src/a.ts": base });
      const r = memod(repo.dir, "lint");
      assert.doesNotMatch(r.stderr, /not logged/);
      assert.equal(readEvents(repo.dir).length, 2);
    } finally {
      repo.cleanup();
    }
  });
});

describe("stale-premise via mem", () => {
  function fakeMem(responses: Record<string, string>, opts: { fail?: boolean } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "memod-mem-"));
    const log = path.join(dir, "calls.log");
    const cases = Object.entries(responses)
      .map(([ref, body]) => `  '${ref}') printf '%s\\n' '${body}' ;;`)
      .join("\n");
    fs.writeFileSync(
      path.join(dir, "mem"),
      opts.fail
        ? `#!/bin/sh\necho "$@" >> '${log}'\necho 'mem: broken' >&2\nexit 1\n`
        : `#!/bin/sh\necho "$@" >> '${log}'\nfor last; do :; done\ncase "$last" in\n${cases}\n  *) echo 'unknown ref' >&2; exit 1 ;;\nesac\n`,
      { mode: 0o755 },
    );
    const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => l.trim().split(/\s+/).at(-1)!) : []);
    return { dir, path: `${dir}:${process.env.PATH}`, calls, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
  }
  const zoom = (line: string) => `<memo>\n<items>\n${line}\n</items>\n</memo>`;
  const sym = (topic: string, ref: string, name: string) => `/**\n * owns: [[${topic}]]\n * premise: ${ref}\n */\nexport function ${name}() {}\n`;
  const hdr = (topic: string, ref: string) => `/**\n * module: [[${topic}]]\n * premise: ${ref}\n */\n`;

  it("post: a superseded or stale item raises stale-premise for symbols and file headers; dropped or unmarked items raise nothing", () => {
    const repo = makeRepo({ "src/old.ts": sym("x-old-thing", "9+1", "old") });
    const mem = fakeMem({
      "1+1": zoom("open item (superseded by 2+1)"),
      "5+1": zoom("decided x (stale: no longer true)"),
      "3+1": zoom("open item (dropped by 3+1)"),
      "4+1": zoom("open item plain"),
    });
    try {
      write(repo.dir, {
        "src/s1.ts": sym("x-s-one", "1+1", "s1"),
        "src/s5.ts": sym("x-s-five", "5+1", "s5"),
        "src/s3.ts": sym("x-s-three", "3+1", "s3"),
        "src/s4.ts": sym("x-s-four", "4+1", "s4"),
        "src/h1.ts": hdr("x-h-one", "1+1") + "const z = 1;\nexport { z };\n",
      });
      const r = memodEnv(repo.dir, { PATH: mem.path }, "lint");
      const stale = findings(r.stdout).filter((f) => f.rule === "stale-premise");
      assert.deepEqual(stale.map((f) => f.file).sort(), ["src/h1.ts", "src/s1.ts", "src/s5.ts"], r.stdout);
      assert.match(stale.find((f) => f.file === "src/s1.ts")!.message, /1\+1/);
      assert.match(stale.find((f) => f.file === "src/h1.ts")!.message, /1\+1/);
    } finally {
      mem.cleanup();
      repo.cleanup();
    }
  });

  it("post: refs cited only in unchanged files are not looked up, and each distinct ref is looked up once", () => {
    const repo = makeRepo({ "src/old.ts": sym("x-old-thing", "9+1", "old") });
    const mem = fakeMem({ "1+1": zoom("x (superseded by 2+1)"), "4+1": zoom("x") });
    try {
      write(repo.dir, {
        "src/a.ts": sym("x-a-one", "1+1", "a") + sym("x-a-two", "1+1", "a2") + sym("x-a-four", "4+1", "a4"),
        "src/b.ts": sym("x-b-one", "1+1", "b"),
      });
      memodEnv(repo.dir, { PATH: mem.path }, "lint");
      assert.deepEqual(mem.calls().sort(), ["1+1", "4+1"]);
    } finally {
      mem.cleanup();
      repo.cleanup();
    }
  });

  it("post: with no mem on PATH, lint prints nothing about premises and still lints", () => {
    const repo = makeRepo({});
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), "memod-bin-"));
    try {
      // process.execPath, not `command -v node`: a version-manager shim (mise, asdf) resolves to the manager itself.
      fs.symlinkSync(process.execPath, path.join(bin, "node"));
      const git = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
      fs.symlinkSync(fs.realpathSync(git), path.join(bin, "git"));
      write(repo.dir, { "src/a.ts": sym("x-a-one", "1+1", "a"), "src/u.ts": "export function u() {}\n" });
      const r = memodEnv(repo.dir, { PATH: bin }, "lint");
      assert.equal(r.status, 1, r.stdout + r.stderr);
      assert.match(r.stdout, /untagged-export/);
      assert.doesNotMatch(r.stdout + r.stderr, /premise/i);
    } finally {
      fs.rmSync(bin, { recursive: true, force: true });
      repo.cleanup();
    }
  });

  it("post: a failing mem prints one 'premises not checked' line and raises no stale-premise", () => {
    const repo = makeRepo({});
    const mem = fakeMem({}, { fail: true });
    try {
      write(repo.dir, { "src/a.ts": sym("x-a-one", "1+1", "a") + sym("x-a-two", "2+1", "a2") });
      const r = memodEnv(repo.dir, { PATH: mem.path }, "lint");
      assert.equal(r.stderr.split("\n").filter((l) => /premises not checked/.test(l)).length, 1, r.stderr);
      assert.doesNotMatch(r.stdout, /stale-premise/);
    } finally {
      mem.cleanup();
      repo.cleanup();
    }
  });
});

describe("formatTag", () => {
  it("post: prints a premise as `premise: 12+1`", () => {
    assert.equal(formatTag({ kind: "premise", ref: "12+1" as MemoRef } satisfies Tag), "premise: 12+1");
  });
});
