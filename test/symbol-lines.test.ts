import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { describe, it } from "node:test";
import { codeGraph } from "../src/graph.pure.ts";
import type { Graph } from "../src/graph.pure.ts";
import { parserId } from "../src/index-build.ts";
import { sourceIndex } from "./intent-graph-support.ts";
import { command, graph, inRepo } from "./graph-test-support.ts";
import { git, write } from "./support.ts";
import { RANGE_CASES, REGRESSION_FILES, REGRESSION_RANGES } from "./symbol-lines-cases.ts";

type SymbolNode = Extract<Graph["nodes"][number], { kind: "symbol" }>;
const symbols = (g: Graph): SymbolNode[] => g.nodes.filter((n): n is SymbolNode => n.kind === "symbol");
const ranges = (g: Graph) => symbols(g).map(n => [n.name, n.line, n.endLine]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
const sorted = (r: readonly (readonly [string, number, number])[]) => [...r].sort((a, b) => a[0].localeCompare(b[0]));

function shape(g: Graph): void {
  for (const n of g.nodes) {
    if (n.kind === "symbol") {
      assert.deepEqual(Object.keys(n).sort(), ["endLine", "id", "kind", "line", "name"], n.id);
      assert.ok(Number.isInteger(n.line) && Number.isInteger(n.endLine) && n.line >= 1 && n.endLine >= n.line, JSON.stringify(n));
    } else {
      assert.equal("line" in n, false, n.id);
      assert.equal("endLine" in n, false, n.id);
    }
  }
}

function bounds(g: Graph, files: Record<string, string>): void {
  shape(g);
  for (const [file, source] of Object.entries(files)) {
    const lineCount = source.split(/\r?\n/).length - (source.endsWith("\n") ? 1 : 0);
    const nodes = symbols(g).filter(n => n.name.startsWith(`${file}#`));
    for (const n of nodes) assert.ok(n.endLine <= lineCount, `${n.id}: ${n.endLine} > ${lineCount}`);
    for (const [i, a] of nodes.entries()) for (const b of nodes.slice(i + 1)) {
      assert.ok(a.endLine < b.line || b.endLine < a.line ||
        (a.line <= b.line && b.endLine <= a.endLine) || (b.line <= a.line && a.endLine <= b.endLine),
      `${a.id} ${a.line}..${a.endLine} crosses ${b.id} ${b.line}..${b.endLine}`);
    }
  }
}

describe("symbol line ranges from G222–G236", () => {
  for (const c of RANGE_CASES) it(c.name, () => {
    const files = { [c.file]: c.source };
    const expected = sorted(c.ranges.map(([name, first, last]) => [`${c.file}#${name}`, first, last]));
    const pure = codeGraph(sourceIndex(files));
    bounds(pure, files);
    inRepo(files, dir => {
      const output = graph(dir);
      bounds(output, files);
      assert.deepEqual(ranges(output), ranges(pure), "CLI and pure readers agree");
      assert.deepEqual(ranges(output), expected, c.source);
    });
  });

  for (const ext of ["ts", "js", "rs", "swift", "kt", "ex", "zig"]) {
    const bodies: Record<string, string> = {
      ts: "export function f() {\n  return 1;\n}", js: "export function f() {\n  return 1;\n}",
      rs: "pub fn f() {\n  1;\n}", swift: "func f() {\n  print(1)\n}",
      kt: "fun f() {\n  println(1)\n}", ex: "defmodule Example do\n  def f() do\n    :ok\n  end\nend",
      zig: "pub fn f() u8 {\n  return 1;\n}",
    };
    for (const ending of ["", "\n"]) for (const crlf of [false, true]) it(`G229 G230 ${ext} ${crlf ? "CRLF" : "LF"} ${ending ? "final newline" : "no final newline"}`, () => {
      const file = `a.${ext}`;
      const source = (bodies[ext]! + ending).replace(/\n/g, crlf ? "\r\n" : "\n");
      const expected = [[`${file}#f`, ext === "ex" ? 2 : 1, ext === "ex" ? 4 : 3]];
      const g = codeGraph(sourceIndex({ [file]: source }));
      assert.deepEqual(ranges(g), expected);
      inRepo({ [file]: source }, dir => {
        const actual = graph(dir);
        bounds(actual, { [file]: source });
        assert.deepEqual(ranges(actual), expected);
      });
    });
  }

  for (const ext of ["ts", "js"]) it(`G229 ${ext} one-line EOF without newline`, () => {
    inRepo({ [`a.${ext}`]: "export const x = 1" }, dir => assert.deepEqual(ranges(graph(dir)), [[`a.${ext}#x`, 1, 1]]));
  });

  it("G222 all node kinds and history preserve the symbol ranges", () => {
    const files = { ...REGRESSION_FILES, "intent.ts": 'import "node:fs";\n/**\n * owns: [[x-intent]]\n * decided: pure because easy to test\n * verified: range-check\n * premise: 1234+1\n */\nexport function intent() {}\n' };
    inRepo(files, dir => {
      const plain = graph(dir);
      const history = command(dir, "graph", "--history");
      assert.equal(history.status, 0, history.stderr);
      assert.equal(history.stderr, "");
      const withHistory: Graph = JSON.parse(history.stdout);
      shape(plain);
      shape(withHistory);
      assert.deepEqual([...new Set(withHistory.nodes.map(n => n.kind))].sort(), ["check", "commit", "decision", "file", "memo", "package", "symbol", "topic"]);
      assert.deepEqual(ranges(withHistory), ranges(plain));
      assert.deepEqual(ranges(plain).filter(r => r[0] !== "intent.ts#intent"), sorted(REGRESSION_RANGES));
    });
  });

  it("G234 old cache rebuilds every reader and members, then a warm lint reuses ranges", () => {
    const old = fs.readFileSync(path.join(import.meta.dirname, "symbol-lines-before-cache.json"), "utf8");
    assert.equal(old.includes('"endLine"'), false);
    assert.notEqual(JSON.parse(old).parser, parserId());
    inRepo(REGRESSION_FILES, dir => {
      const cacheFile = path.join(dir, ".git/memod/index-cache.json");
      write(dir, { ".git/memod/index-cache.json": old });
      const first = command(dir, "lint", "--only", "a.ts");
      assert.equal(first.status, 1, first.stderr); // naked is intentionally untagged.
      assert.equal(first.stderr, "");
      const rebuilt = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
      assert.equal(rebuilt.parser, parserId());
      const entries = Object.values(rebuilt.entries) as { symbols: { id: string; line: number; endLine: number; codeHash: string }[] }[];
      const records = entries.flatMap(e => e.symbols);
      assert.deepEqual(sorted(records.map(s => [s.id, s.line, s.endLine])), sorted(REGRESSION_RANGES));
      assert.deepEqual(ranges(graph(dir)), sorted(REGRESSION_RANGES));
      // A cache-only hash marker proves lint read the new entries instead of
      // merely reparsing the same source into equal coordinates.
      for (const s of records) s.codeHash = "cached-range-positive-control";
      fs.writeFileSync(cacheFile, JSON.stringify(rebuilt));
      assert.deepEqual(command(dir, "lint", "--only", "a.ts"), first);
      const warm = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
      assert.deepEqual(warm, rebuilt);
      assert.deepEqual(ranges(graph(dir)), sorted(REGRESSION_RANGES));
    });
  });

  it("G236 topics, history, view and lint keep pre-change output bytes", () => {
    // Golden output and old cache were produced by 3853001^, not this implementation.
    // Only the temporary commit id and date are normalized; source lines stay exact.
    const before = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "symbol-lines-before-commands.json"), "utf8")) as { args: string[]; result: ReturnType<typeof command> }[];
    inRepo(REGRESSION_FILES, dir => {
      write(dir, { "tools/mem": "#!/bin/sh\nexit 0\n" });
      fs.chmodSync(path.join(dir, "tools/mem"), 0o755);
      const sha = git(dir, "rev-parse", "HEAD").trim();
      for (const { args, result } of before) {
        const ran = spawnSync(process.execPath, [path.resolve(import.meta.dirname, "../src/main.ts"), ...args], { cwd: dir, encoding: "utf8", env: { ...process.env, PATH: `${path.join(dir, "tools")}:${process.env.PATH}` } });
        assert.ifError(ran.error);
        const actual = { status: ran.status, stdout: ran.stdout, stderr: ran.stderr };
        const normalize = (text: string) => text.replaceAll(sha, "<commit>").replaceAll(sha.slice(0, 7), "<commit>").replace(/\d{4}-\d{2}-\d{2}/g, "<date>");
        assert.deepEqual({ ...actual, stdout: normalize(actual.stdout), stderr: normalize(actual.stderr) }, result, args.join(" "));
      }
    });
  });

  it("G236 real repository graph ranges stay in files, start on their names and never cross", () => {
    const repo = path.resolve(import.meta.dirname, "..");
    const r = spawnSync(process.execPath, [path.join(repo, "dist/main.js"), "graph"], { cwd: repo, encoding: "utf8", maxBuffer: 32 * 1024 * 1024, timeout: 60_000 });
    assert.ifError(r.error);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, "");
    const g: Graph = JSON.parse(r.stdout);
    const nodes = symbols(g);
    assert.ok(nodes.length > 100, "positive control: real repository symbols must be present");
    const files = Object.fromEntries(g.nodes.filter(n => n.kind === "file").map(n => [n.name, fs.readFileSync(path.join(repo, n.name), "utf8")]));
    bounds(g, files);
    const failures: string[] = [];
    for (const n of nodes) {
      const split = n.name.indexOf("#");
      const file = n.name.slice(0, split);
      const name = n.name.slice(split + 1);
      const firstLine = files[file]!.split(/\r?\n/)[n.line - 1]!;
      if (!firstLine.includes(name)) failures.push(`${n.id} at ${n.line}: ${firstLine}`);
    }
    assert.deepEqual(failures, [], "every real declaration starts on its name");
  });
});
