import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { extractRecords } from "../src/extract.pure.ts";
import { parserId } from "../src/index-build.ts";
import { command, error, graph, inRepo, ok, owner, rows } from "./graph-test-support.ts";
import { assertCase, assertMovedDeclarations, assertUses, B, CACHE_FILES, REFERENCE_REGRESSION, REORDERED_SYMBOL_DETERMINISM, SYMBOL_CASES, SYMBOL_DETERMINISM } from "./symbol-graph-support.ts";
import { findings, write } from "./support.ts";

const explanation = "distance 1 uses it directly, distance n through n-1 other symbols";
const CHAIN = { ...CACHE_FILES, "src/c.ts": 'import { f } from "./a.ts";\nexport function k() { f(); }\n' };
const LANGUAGES = {
  "src/lib.rs": "pub fn parse() {}\n",
  "src/lib.swift": "func parse() {}\n",
  "src/lib.kt": "fun parse() = 1\n",
  "src/lib.ex": "defmodule Lib do\n  def parse(), do: :ok\nend\n",
  "src/lib.zig": "pub fn parse() void {}\n",
};

describe("memod graph symbol edges through the real CLI", () => {
  for (const c of SYMBOL_CASES) it(c.name, () => inRepo(c.files, (dir) => assertCase(graph(dir), c)));

  it("G61: every language gets exact symbol nodes and duplicate declarations get one node", () => {
    inRepo({ ...LANGUAGES, "src/a.ts": "function h() {}\nfunction h() {}\nvar x; var x;\n" }, (dir) => {
      const expected = ["src/a.ts#h", "src/a.ts#x", ...Object.keys(LANGUAGES).map((f) => `${f}#parse`)].sort();
      assert.deepEqual(graph(dir).nodes.filter((n) => n.kind === "symbol"), expected.map((name) => ({ id: `symbol:${name}`, kind: "symbol", name, line: name === "src/a.ts#h" || name === "src/lib.ex#parse" ? 2 : name === "src/a.ts#x" ? 3 : 1, endLine: name === "src/a.ts#h" || name === "src/lib.ex#parse" ? 2 : name === "src/a.ts#x" ? 3 : 1 })));
    });
  });

  it("G62 G63: complete graph sorts uses after imports and owns, then by endpoints", () => {
    inRepo({ "a.ts": 'import { g, type T } from "./b.ts";\n' + owner("x-symbol-f") + "export function f(x: T) { g(); g(); }\n", "b.ts": "export interface T {}\n" + B }, (dir) => {
      const g = graph(dir);
      assertUses(g, [["a.ts#f", "b.ts#T", true], ["a.ts#f", "b.ts#g", false]]);
      assert.deepEqual(g.edges.map((e) => [e.kind, e.from, e.to]), [
        ["imports", "file:a.ts", "file:b.ts"], ["owns", "file:a.ts", "topic:x-symbol-f"],
        ["uses", "symbol:a.ts#f", "symbol:b.ts#T"], ["uses", "symbol:a.ts#f", "symbol:b.ts#g"],
      ]);
    });
  });
});

describe("memod uses file:symbol", () => {
  it("G89 G103: self references are omitted from uses output", () => {
    inRepo({ "src/b.ts": "export function g() { g(); }\n" }, (dir) => ok(dir, ["uses", "src/b.ts:g"], "no indexed symbol uses src/b.ts:g, directly or through other symbols\n"));
  });

  it("G90: same-file mutual uses terminate and list the other symbol once", () => {
    inRepo({ "a.ts": "export function p() { q(); }\nexport function q() { p(); p(); }\n" }, (dir) => ok(dir, ["uses", "a.ts:p"], `1 symbol uses a.ts:p: ${explanation}\ndistance  symbol\n1  a.ts:q\n`));
  });

  it("G91: cross-file mutual uses terminate and omit the starting symbol", () => {
    inRepo({ "src/a.ts": 'import { g } from "./b.ts";\nexport function f() { g(); }\n', "src/b.ts": 'import { f } from "./a.ts";\nexport function g() { f(); }\n' }, (dir) => ok(dir, ["uses", "src/a.ts:f"], `1 symbol uses src/a.ts:f: ${explanation}\ndistance  symbol\n1  src/b.ts:g\n`));
  });

  it("G102: exact plural output and transitive distances", () => {
    inRepo(CHAIN, (dir) => ok(dir, ["uses", "src/b.ts:g"], `2 symbols use src/b.ts:g: ${explanation}\ndistance  symbol\n1  src/a.ts:f\n2  src/c.ts:k\n`));
  });

  it("G102: distances are minimal and equal-distance names sort", () => {
    inRepo({ ...CHAIN, "src/c.ts": 'import { f } from "./a.ts";\nimport { g } from "./b.ts";\nexport function k() { f(); g(); }\nexport function j() { f(); }\n' }, (dir) => ok(dir, ["uses", "src/b.ts:g"], `3 symbols use src/b.ts:g: ${explanation}\ndistance  symbol\n1  src/a.ts:f\n1  src/c.ts:k\n2  src/c.ts:j\n`));
  });

  it("G102: equal-distance users are ordered by file then symbol name", () => {
    inRepo({ ...CACHE_FILES, "src/c.ts": 'import { g } from "./b.ts";\nexport function z() { g(); }\nexport function a() { g(); }\n' }, (dir) => ok(dir, ["uses", "src/b.ts:g"], `3 symbols use src/b.ts:g: ${explanation}\ndistance  symbol\n1  src/a.ts:f\n1  src/c.ts:a\n1  src/c.ts:z\n`));
  });

  it("G102: exact singular output", () => {
    inRepo(CACHE_FILES, (dir) => ok(dir, ["uses", "src/b.ts:g"], `1 symbol uses src/b.ts:g: ${explanation}\ndistance  symbol\n1  src/a.ts:f\n`));
  });

  it("G103: a symbol with no user prints one line and exits zero", () => {
    inRepo(CACHE_FILES, (dir) => ok(dir, ["uses", "src/a.ts:f"], "no indexed symbol uses src/a.ts:f, directly or through other symbols\n"));
  });

  it("G104: missing, destructured and method names are unknown symbols", () => {
    inRepo({ "src/b.ts": "export const { g2 } = obj;\nexport class C { m() {} }\n" + B }, (dir) => {
      for (const name of ["nope", "g2", "m", "C.m"]) error(dir, ["uses", `src/b.ts:${name}`], `no indexed symbol is named src/b.ts:${name}`);
    });
  });

  for (const [file, source] of Object.entries(LANGUAGES)) it(`G105: ${file} follows the current language support contract`, () => {
    inRepo({ [file]: source }, (dir) => {
      if (/\.(rs|swift)$/.test(file)) ok(dir, ["uses", `${file}:parse`], `no indexed symbol uses ${file}:parse, directly or through other symbols\n`);
      else error(dir, ["uses", `${file}:parse`], `${file}:parse is in a language without symbol edges: only TypeScript, JavaScript, Rust and Swift have them; memod uses ${file} lists the files that import it`);
    });
  });

  for (const extension of ["js", "mjs", "cjs", "jsx"]) it(`G105: .${extension} has symbol edges and symbol users`, () => {
    inRepo({ [`a.${extension}`]: `import { g } from "./b.${extension}";\nexport function f() { g(); }\n`, [`b.${extension}`]: B }, (dir) => {
      assertUses(graph(dir), [[`a.${extension}#f`, `b.${extension}#g`, false]]);
      ok(dir, ["uses", `b.${extension}:g`], `1 symbol uses b.${extension}:g: ${explanation}\ndistance  symbol\n1  a.${extension}:f\n`);
    });
  });

  it("G106: dotted and absolute file:symbol targets print normalized names", () => {
    inRepo(CACHE_FILES, (dir) => {
      const expected = command(dir, "uses", "src/b.ts:g");
      assert.equal(expected.status, 0, expected.stderr);
      for (const arg of ["./src/b.ts:g", `${path.join(dir, "src/b.ts")}:g`]) assert.deepEqual(command(dir, "uses", arg), expected);
    });
  });

  it("G107: a colon splits only when the prefix names an indexed file", () => {
    inRepo(CACHE_FILES, (dir) => {
      for (const arg of ["node:fs", "C:\\src\\b.ts", "missing.ts:g"]) error(dir, ["uses", arg], `no indexed file or owned topic is named ${arg}`);
    });
  });

  it("G106 G108: an existing colon filename wins; symbol arguments split at the last colon", () => {
    inRepo({ "src/odd:g.ts": "export function target() {}\n", "src/a.ts": 'import { target } from "./odd:g.ts";\nexport function caller() { target(); }\n', "src/b.ts": "export const index = 1;\n" }, (dir) => {
      ok(dir, ["uses", "src/odd:g.ts"], "1 file imports src/odd:g.ts: distance 1 imports it directly, distance n through n-1 other files\ndistance  file\n1  src/a.ts\n");
      ok(dir, ["uses", "src/odd:g.ts:target"], `1 symbol uses src/odd:g.ts:target: ${explanation}\ndistance  symbol\n1  src/a.ts:caller\n`);
      ok(dir, ["uses", "src/b.ts:index"], "no indexed symbol uses src/b.ts:index, directly or through other symbols\n");
    });
  });

  it("G109 G110 G114: references across a barrel do not add file links, topic dependents or file paths", () => {
    inRepo(REFERENCE_REGRESSION, (dir) => {
      assertUses(graph(dir), [["src/a.ts#f", "src/b.ts#g", false]]);
      ok(dir, ["uses", "src/b.ts"], "no indexed file imports src/b.ts, directly or through other files\n");
      assert.deepEqual(rows(dir, "uses", "x-symbol-shared"), [[0, "src/a.ts"], [0, "src/b.ts"]]);
      error(dir, ["path", "src/a.ts", "src/b.ts"], "src/a.ts does not import src/b.ts, directly or through other files");
      error(dir, ["path", "src/a.ts:f", "src/b.ts"], "no indexed file is named src/a.ts:f");
      error(dir, ["path", "src/a.ts", "src/b.ts:g"], "no indexed file is named src/b.ts:g");
    });
  });
});

describe("symbol graph determinism, cache and old behavior", () => {
  it("G111: repeat bytes and symbol users stay fixed; moved declarations change only ranges", () => {
    inRepo(SYMBOL_DETERMINISM, (first) => inRepo(REORDERED_SYMBOL_DETERMINISM, (second) => {
      for (const args of [["graph"], ["uses", "src/b.ts:g"]]) {
        const r = command(first, ...args);
        assert.equal(r.status, 0, r.stderr);
        assert.deepEqual(command(first, ...args), r);
        const reordered = command(second, ...args);
        assert.equal(reordered.status, 0, reordered.stderr);
        if (args[0] === "graph") assertMovedDeclarations(JSON.parse(r.stdout), JSON.parse(reordered.stdout));
        else assert.deepEqual(reordered, r);
      }
    }));
  });

  it("G112: a real pre-step cache cannot hide references after upgrading the parser", () => {
    const old = fs.readFileSync(path.join(import.meta.dirname, "symbol-graph-old-cache.json"), "utf8");
    const before = JSON.parse(old);
    assert.notEqual(before.parser, parserId());
    assert.ok(Object.keys(before.entries).length >= 2);
    assert.equal(old.includes('"refs"'), false);
    inRepo(CACHE_FILES, (dir) => {
      write(dir, { ".git/memod/index-cache.json": old });
      assertUses(graph(dir), [["src/a.ts#f", "src/b.ts#g", false]]);
      ok(dir, ["uses", "src/b.ts:g"], `1 symbol uses src/b.ts:g: ${explanation}\ndistance  symbol\n1  src/a.ts:f\n`);
    });
  });

  it("G113: renaming the target after lint leaves unchanged cached callers unresolved", () => {
    inRepo(CACHE_FILES, (dir) => {
      const r = command(dir, "lint");
      assert.ok(r.status === 0 || r.status === 1, r.stderr);
      const cachePath = path.join(dir, ".git/memod/index-cache.json");
      const cachedCaller = () => Object.values(JSON.parse(fs.readFileSync(cachePath, "utf8")).entries).find((entry: any) => entry.file.file === "src/a.ts") as { symbols: { symbol: string; refs: unknown[] }[] };
      const before = cachedCaller();
      assert.deepEqual(before.symbols.find((s) => s.symbol === "f")!.refs, [{ name: "g", specifier: "./b.ts", typeOnly: false }]);
      assertUses(graph(dir), [["src/a.ts#f", "src/b.ts#g", false]]);
      write(dir, { "src/b.ts": "export function g2() {}\n" });
      const afterEdit = command(dir, "lint");
      assert.ok(afterEdit.status === 0 || afterEdit.status === 1, afterEdit.stderr);
      assert.deepEqual(cachedCaller(), before);
      const g = graph(dir);
      assertUses(g, []);
      assert.equal(g.nodes.some((n) => n.id === "symbol:src/b.ts#g"), false);
      assert.ok(g.nodes.some((n) => n.id === "symbol:src/b.ts#g2"));
      ok(dir, ["uses", "src/b.ts:g2"], "no indexed symbol uses src/b.ts:g2, directly or through other symbols\n");
    });
  });

  it("G114: lint findings and view bytes match pre-symbol commit c97d14a", () => {
    const before = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "symbol-graph-before.json"), "utf8"));
    inRepo(REFERENCE_REGRESSION, (dir) => {
      const r = command(dir, "lint");
      assert.deepEqual(r, before.lint);
      assert.deepEqual(findings(r.stdout).filter((f) => f.rule === "duplicate-owner").map((f) => f.file).sort(), ["src/a.ts", "src/b.ts"]);
      assert.deepEqual(command(dir, "view", "Symbol regression", "symbol-regression.json"), before.view);
    });
  });

  for (const source of ["export function bad( { g(", 'import { g } from "./b.ts";\nexport function f() { g(); }\nexport function bad( { g(']) it(`G115: malformed source never crashes (${source.split("\n").at(-1)})`, () => {
    const read = extractRecords("src/a.ts", source);
    assert.ok(read.problems.some((p) => p.rule === "parse-error"));
    inRepo({ "src/a.ts": source, "src/b.ts": B }, (dir) => {
      const r = command(dir, "graph");
      assert.ok(r.status === 0 || r.status === 1, r.stderr);
      assert.doesNotMatch(r.stderr, /TypeError|SyntaxError|ReferenceError|\n\s+at /);
      if (r.status === 0) {
        assert.equal(r.stderr, "");
        const g = JSON.parse(r.stdout);
        assert.deepEqual(g.nodes.filter((n: { kind: string; name: string }) => n.kind === "symbol" && n.name.startsWith("src/a.ts#")).map((n: { name: string }) => n.name).sort(), [...new Set(read.symbols.map((s) => s.id))].sort());
      }
      for (const arg of ["src/a.ts", "src/a.ts:bad"]) {
        const uses = command(dir, "uses", arg);
        assert.ok(uses.status === 0 || uses.status === 1, uses.stderr);
        assert.doesNotMatch(uses.stderr, /TypeError|SyntaxError|ReferenceError|\n\s+at /);
      }
    });
  });
});
