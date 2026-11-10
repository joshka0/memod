import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extractSwiftRecords } from "../src/extract-swift.pure.ts";
import { names, read } from "./swift-support.ts";

const AFTER = "public func after() {}\n";

describe("S12b: a string in an interpolation does not end the outer string", () => {
  const cases: [string, string][] = [
    ["a plain string", 'let s = "v: \\(f("{"))"\n'],
    ["a plain string with a closing brace", 'let s = "v: \\(f("}"))"\n'],
    ["a plain string with text around the interpolation", 'let s = "a \\(f("{")) b \\(g("{{")) c"\n'],
    ["a plain string with an interpolation inside an interpolation", 'let s = "\\(f("\\(g("{"))"))"\n'],
    ["a plain string with an escaped quote after the interpolation", 'let s = "\\(f("{")) \\" {"\n'],
    ["a multi-line string", 'let s = """\n  v: \\(f("{"))\n  """\n'],
    ["a multi-line string with a function call on several lines", 'let s = """\n  v: \\(f(\n  "{"))\n  """\n'],
    ["a raw string", 'let s = #"\\#(f("{"))"#\n'],
    ["a raw string with two hashes", 'let s = ##"\\##(f("}"))"##\n'],
    ["a raw multi-line string", 'let s = #"""\n  \\#(f("{"))\n  """#\n'],
  ];
  for (const [name, decl] of cases)
    it(`S12b: the next declaration still gives a symbol after ${name}`, () => {
      const r = read(`${decl}${AFTER}`);
      assert.deepEqual(r.symbols.map((s) => s.symbol), ["s", "after"]);
      assert.equal(r.symbols[1]!.line, decl.split("\n").length);
    });

  it("S12b: a brace in the nested string does not change the depth inside a function body", () => {
    const source = [
      "public func f() {",
      '    let a = "\\(g("}"))"',
      '    let b = "\\(g("{"))"',
      "    let inner = 1",
      "}",
      AFTER,
    ].join("\n");
    assert.deepEqual(names(source), ["f", "after"]);
  });

  it("S12b: a brace in the nested string does not hide a declaration that follows on the next line", () => {
    assert.deepEqual(names('let a = "\\(f("{"))"\nlet b = "\\(f("}"))"\nlet c = 1\n'), ["a", "b", "c"]);
  });

  it("S12b: declaration-like text inside the string, outside the interpolation, gives no symbol", () => {
    assert.deepEqual(names(`let s = """\n  func fake() {}\n  \\(f("{"))\n  func fake2() {}\n  """\n${AFTER}`), ["s", "after"]);
  });

  it("S12b: a nested string without a brace, as in a dictionary lookup, leaves the symbols alone", () => {
    assert.deepEqual(names(`let s = "\\(dict["key"])"\n${AFTER}`), ["s", "after"]);
  });

  const notInterpolations: [string, string][] = [
    ["an escaped backslash before a parenthesis", 'let s = "\\\\(f(" // {\n'],
    ["a backslash-parenthesis in a raw string", 'let s = #"\\(f("#\n'],
    ["a one-hash escape in a two-hash raw string", 'let s = ##"\\#(f("##\n'],
  ];
  for (const [name, decl] of notInterpolations)
    it(`S12b: ${name} is not an interpolation, so the string ends where it should`, () => {
      assert.deepEqual(names(`${decl}${AFTER}`), ["s", "after"]);
    });

  const unterminated: [string, string][] = [
    ["a plain string", 'let s = "v: \\(f('],
    ["a plain string with an open nested string", 'let s = "v: \\(f("abc'],
    ["a plain string at its last character", 'let s = "\\('],
    ["a multi-line string", 'let s = """\n  \\(f("{"'],
    ["a raw string", 'let s = #"\\#(f("{"'],
    ["a raw string at its last character", 'let s = ##"\\##('],
    ["an interpolation cut off before a declaration", `let s = "v: \\(f(\n${AFTER}`],
  ];
  for (const [name, source] of unterminated)
    it(`S12b: an unterminated interpolation in ${name} never throws`, () => {
      const r = extractSwiftRecords("Sources/odd.swift", source);
      assert.equal(r.file.file, "Sources/odd.swift");
      assert.ok(Array.isArray(r.symbols) && Array.isArray(r.problems) && Array.isArray(r.file.imports));
      assert.equal(r.symbols[0]?.symbol, "s");
    });
});
