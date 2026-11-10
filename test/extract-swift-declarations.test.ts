import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extractSwiftRecords } from "../src/extract-swift.pure.ts";
import { FILE, names, read, tagsOf } from "./swift-support.ts";

describe("S1-S5: file header", () => {
  it("S1: the first /// run with module: is the header, after blank lines and a // license", () => {
    const r = read("// Copyright 2026 Acme\n// All rights reserved.\n\n/// Widgets for the store.\n/// module: [[x-widgets]]\n/// premise: 55+1\n\npublic func build() {}\n");
    assert.equal(r.file.header?.module, "x-widgets");
    assert.deepEqual(r.file.header?.tags.filter((t) => t.kind === "premise"), [{ kind: "premise", ref: "55+1" }]);
    assert.equal(r.file.file, FILE);
    assert.deepEqual(r.problems, []);
  });

  it("S1: a header run directly above a declaration is not that declaration's doc comment", () => {
    const r = read("/// module: [[x-widgets]]\n/// owns: [[x-widgets-build]]\npublic func build() {}\n");
    assert.equal(r.file.header?.module, "x-widgets");
    assert.deepEqual(r.symbols.map((s) => [s.symbol, s.tags]), [["build", []]]);
  });

  it("S2: a first /// run without module: is no header but the doc comment of the declaration below", () => {
    const r = read("/// Builds one.\n/// owns: [[x-widgets-build]]\npublic func build() {}\n");
    assert.equal(r.file.header, undefined);
    assert.deepEqual(tagsOf("/// Builds one.\n/// owns: [[x-widgets-build]]\npublic func build() {}\n", "build"), [{ kind: "owns", topic: "x-widgets-build" }]);
    assert.equal(read("/// boundary: pure\n/// owns: [[x-widgets-build]]\npublic func build() {}\n").file.header, undefined);
    assert.equal(read("public func build() {}\n").file.header, undefined);
  });

  it("S3: boundary: pure sets the header pure; io and a missing boundary leave it not pure", () => {
    assert.equal(read("/// module: [[x-widgets]]\n/// boundary: pure\n").file.header?.pure, true);
    assert.equal(read("/// module: [[x-widgets]]\n/// boundary: io\n").file.header?.pure, false);
    assert.equal(read("/// module: [[x-widgets]]\n").file.header?.pure, false);
  });

  it("S3: imports: lists the allowed imports in order, and none allows nothing", () => {
    assert.deepEqual(read("/// module: [[x-widgets]]\n/// imports: Foundation, UIKit\n").file.header?.allowedImports, ["Foundation", "UIKit"]);
    assert.deepEqual(read("/// module: [[x-widgets]]\n/// imports: none\n").file.header?.allowedImports, []);
  });

  it("S4: a malformed header tag gives one malformed-tag finding at the file line of that tag line", () => {
    const r = read("\n/// module: [[x-widgets]]\n/// Prose line.\n/// boundary: maybe\n\npublic func build() {}\n");
    assert.deepEqual(r.problems.map((p) => [p.rule, p.file, p.line]), [["malformed-tag", FILE, 4]]);
  });

  it("S5: a /// run with module: after the first declaration is not a header", () => {
    assert.equal(read("public func build() {}\n\n/// module: [[x-late]]\n/// boundary: pure\npublic func other() {}\n").file.header, undefined);
    assert.equal(read("/// Doc.\npublic func build() {}\n\n/// module: [[x-late]]\npublic func other() {}\n").file.header, undefined);
  });

  it("S5: a late /// run does not change the real header", () => {
    const r = read("/// module: [[x-widgets]]\n\npublic func build() {}\n\n/// boundary: pure\n/// imports: Evil\npublic func other() {}\n");
    assert.equal(r.file.header?.module, "x-widgets");
    assert.equal(r.file.header?.pure, false);
    assert.deepEqual(r.file.header?.allowedImports, []);
  });
});

describe("S6-S9: which declarations give symbols", () => {
  it("S6: func, let, var, class, struct, enum, actor, protocol and typealias give one symbol each at the keyword line", () => {
    const decls = ["func build() {}", "let limit = 3", "var counter = 0", "class Store {}", "struct Point {}", "enum Mode { case on }", "actor Cache {}", "protocol Sink {}", "typealias Id = Int"];
    const r = read(`// top\n\n${decls.join("\n")}\n`);
    assert.deepEqual(r.symbols.map((s) => [s.symbol, s.line]), ["build", "limit", "counter", "Store", "Point", "Mode", "Cache", "Sink", "Id"].map((n, i) => [n, i + 3]));
    assert.ok(r.symbols.every((s) => s.file === FILE && s.id === `${FILE}#${s.symbol}`));
  });

  const access: [string, string, boolean][] = [
    ["func plain() {}", "plain", true],
    ["internal func inside() {}", "inside", true],
    ["package func shared() {}", "shared", true],
    ["public func api() {}", "api", true],
    ["open class Base {}", "Base", true],
    ["private func hidden() {}", "hidden", false],
    ["fileprivate let secret = 1", "secret", false],
    ["private final class Impl {}", "Impl", false],
    ["final private class Impl2 {}", "Impl2", false],
    ["@MainActor private func ui() {}", "ui", false],
  ];
  for (const [line, name, exported] of access)
    it(`S7: ${line} is ${exported ? "exported" : "not exported"}`, () => {
      const s = read(`let before = 1\n${line}\n`).symbols.find((x) => x.symbol === name);
      assert.ok(s !== undefined, `symbols: ${names(line)}`);
      assert.equal(s.exported, exported);
      assert.equal(s.line, 2);
    });

  const modified: [string, string][] = [
    ["public final class Store {}", "Store"],
    ["@MainActor final class Model {}", "Model"],
    ["@objc public func hello() {}", "hello"],
    ["public private(set) var count = 0", "count"],
    ["indirect enum Tree { case leaf }", "Tree"],
    ["nonisolated func probe() {}", "probe"],
    ["nonisolated(unsafe) var shared = 0", "shared"],
    ["@available(iOS 17, *) public func modern() {}", "modern"],
    ["@discardableResult @MainActor public func two() {}", "two"],
    ["public struct Box<T: Hashable> {}", "Box"],
  ];
  for (const [line, name] of modified)
    it(`S8: modifiers and inline attributes keep the declaration (${line})`, () => {
      const s = read(`let before = 1\n${line}\n`).symbols.find((x) => x.symbol === name);
      assert.ok(s !== undefined, `symbols: ${names(line)}`);
      assert.equal(s.line, 2);
      assert.equal(s.exported, true);
    });

  it("S9: protocol and typealias carry typeOnly; the other kinds do not", () => {
    const kinds = ["class A {}", "struct B {}", "enum C {}", "actor D {}", "func e() {}", "let f = 1", "var g = 2", "protocol H {}", "typealias I = Int"];
    const flags = Object.fromEntries(read(kinds.join("\n")).symbols.map((s) => [s.symbol, s.typeOnly === true]));
    assert.deepEqual(flags, { A: false, B: false, C: false, D: false, e: false, f: false, g: false, H: true, I: true });
  });
});

describe("S10-S13: top level only", () => {
  it("S10: nothing in a type, extension, function body or closure gives a symbol, also with wrong indentation", () => {
    const source = [
      "public struct Config {",
      "func method() {",
      "let local = 2",
      "var v = 3",
      "}",
      "struct Inner {}",
      "enum Kind { case a }",
      "}",
      "extension Config {",
      "func extra() {}",
      "var computed: Int { 1 }",
      "}",
      "public func run() {",
      "let x = 1",
      "func closure() {}",
      "if x == 1 {",
      "let z = 3",
      "}",
      "}",
      "let handler: () -> Void = {",
      "let inside = 1",
      "func deep() {}",
      "}",
      "public final class After {}",
      "",
    ].join("\n");
    assert.deepEqual(names(source), ["Config", "run", "handler", "After"]);
    assert.equal(read(source).symbols.find((s) => s.symbol === "After")!.line, 24);
  });

  it("S10: a one-line body with a nested let gives only the function", () => {
    assert.deepEqual(names("public func f() { let x = 1 }\npublic func g() {}\n"), ["f", "g"]);
  });

  it("S11: extension, import, init, operator functions, tuple bindings, precedencegroup and #if lines give no symbol", () => {
    const source = [
      "import Foundation",
      "extension Store {}",
      "init() {}",
      "func + (lhs: Vec, rhs: Vec) -> Vec { lhs }",
      "let (a, b) = pair()",
      "precedencegroup Addition {",
      "  associativity: left",
      "}",
      "public func real() {}",
      "",
    ].join("\n");
    assert.deepEqual(names(source), ["real"]);
  });

  it("S11: declarations inside #if ... #endif at top level count", () => {
    const source = "#if os(iOS)\npublic func ios() {}\n#else\npublic func other() {}\n#endif\npublic func real() {}\n";
    assert.deepEqual(read(source).symbols.map((s) => [s.symbol, s.line]), [["ios", 2], ["other", 4], ["real", 6]]);
  });

  it("S12: braces and declaration-like text in strings, multi-line and raw strings, line comments and nested block comments do not open a scope", () => {
    const source = [
      'let a = "{"',
      'let b = """',
      "  { {",
      "  func fake() {}",
      '  """',
      'let c = #"{ "quoted" {"#',
      'let d = ##"""',
      "  {",
      "  func fake2() {}",
      '  """##',
      "let e = 1 // {",
      "/* outer /* inner { */ still { */",
      'let f = "\\"{"',
      "/*",
      "func fake3() {}",
      "*/",
      "public func after() {}",
      "",
    ].join("\n");
    assert.deepEqual(names(source), ["a", "b", "c", "d", "e", "f", "after"]);
    assert.equal(read(source).symbols.at(-1)!.line, 17);
  });

  it("S12: closing braces in strings, multi-line and raw strings, line comments and nested block comments do not end a scope", () => {
    const source = [
      "public func f() {",
      '    let s = "}"',
      '    let m = """',
      "        }}",
      '        """',
      '    let r = #"}"#',
      "    // } }",
      "    /* } /* } */ } */",
      "    let inner = 1",
      "}",
      "public func after() {}",
      "",
    ].join("\n");
    assert.deepEqual(names(source), ["f", "after"]);
  });

  it("S13: a name in backticks gives the symbol without them", () => {
    const r = read("func `default`() {}\nlet `class` = 1\npublic enum `Type` {}\n");
    assert.deepEqual(r.symbols.map((s) => [s.symbol, s.id]), [
      ["default", `${FILE}#default`],
      ["class", `${FILE}#class`],
      ["Type", `${FILE}#Type`],
    ]);
  });
});

describe("S32: bad input", () => {
  const cases: [string, string][] = [
    ["empty file", ""],
    ["only comments", "// one\n/// two\n//// three\n/* four */\n"],
    ["only blank lines", "\n\n\n"],
    ["unbalanced open braces", "public func f() {\n    if x {\n"],
    ["unbalanced close braces", "}\n}\n}\npublic func g() {}\n"],
    ["unterminated string", 'let s = "abc\npublic func g() {}\n'],
    ["unterminated string at end", 'let s = "abc'],
    ["string ending in a backslash", 'let s = "abc\\'],
    ["unterminated multi-line string", 'let s = """\n  abc\npublic func g() {}\n'],
    ["unterminated raw string", 'let s = ##"abc\npublic func g() {}\n'],
    ["unterminated block comment", "/* never closed\npublic func g() {}\n"],
    ["unterminated nested block comment", "/* a /* b */ c\npublic func g() {}\n"],
    ["lone quote", '"'],
    ["lone hash", "#"],
    ["doc comment at end of file", "/// owns: [[x-widgets-build]]"],
    ["header only", "/// module: [[x-widgets]]"],
    ["control characters", "\u0000\u0001\u0002 public func\n"],
    ["keyword only", "public"],
    ["func without a name", "public func (\n"],
    ["unterminated backtick name", "func `broken\n"],
    ["attribute only", "@MainActor"],
    ["import without a module", "import\n"],
  ];
  for (const [name, source] of cases)
    it(`S32: never throws on ${name}`, () => {
      const r = extractSwiftRecords("Sources/odd.swift", source);
      assert.equal(r.file.file, "Sources/odd.swift");
      assert.ok(Array.isArray(r.symbols) && Array.isArray(r.problems) && Array.isArray(r.file.imports));
    });

  it("S32: an empty file and a file of only comments give no symbols, imports or problems", () => {
    for (const source of ["", "// a\n/// b\n/* c */\n"]) {
      const r = extractSwiftRecords("Sources/odd.swift", source);
      assert.deepEqual([r.symbols, r.file.imports, r.problems], [[], [], []]);
    }
  });

  it("S32: unbalanced braces keep the symbols that can be read", () => {
    assert.deepEqual(names("}\n}\n}\npublic func g() {}\n"), ["g"]);
    assert.deepEqual(names("public func f() {\n    if x {\n"), ["f"]);
  });
});
