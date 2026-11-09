import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extractZigRecords } from "../src/extract-zig.pure.ts";

const FILE = "src/widgets.zig";
const read = (source: string) => extractZigRecords(FILE, source);
const names = (source: string) => read(source).symbols.map((s) => s.symbol);
const tagsOf = (source: string, symbol: string) => read(source).symbols.find((s) => s.symbol === symbol)?.tags;

describe("Z1-Z6: file header", () => {
  it("Z1: leading //! lines with module: give a header, even after blank lines", () => {
    const r = read("\n\n//! Widgets for the store.\n//! module: [[x-widgets]]\n//! premise: 55+1\n\npub fn build() void {}\n");
    assert.ok(r.file.header !== undefined);
    assert.equal(r.file.header.module, "x-widgets");
    assert.deepEqual(r.file.header.tags.filter((t) => t.kind === "premise"), [{ kind: "premise", ref: "55+1" }]);
    assert.equal(r.file.file, FILE);
    assert.deepEqual(r.problems, []);
  });

  it("Z2: //! lines without module: give no header", () => {
    assert.equal(read("//! Just prose about the widgets.\n\npub fn build() void {}\n").file.header, undefined);
    assert.equal(read("//! boundary: pure\n//! owns: [[x-widgets]]\n\npub fn build() void {}\n").file.header, undefined);
  });

  it("Z2: a file with no //! lines has no header", () => {
    assert.equal(read("pub fn build() void {}\n").file.header, undefined);
  });

  it("Z3: boundary: pure sets the header pure", () => {
    assert.equal(read("//! module: [[x-widgets]]\n//! boundary: pure\n").file.header?.pure, true);
  });

  it("Z3: boundary: io and a missing boundary tag leave the header not pure", () => {
    assert.equal(read("//! module: [[x-widgets]]\n//! boundary: io\n").file.header?.pure, false);
    const none = read("//! module: [[x-widgets]]\n").file.header;
    assert.ok(none !== undefined);
    assert.equal(none.pure, false);
  });

  it("Z4: imports: lists the allowed specifiers in order", () => {
    const h = read("//! module: [[x-widgets]]\n//! boundary: pure\n//! imports: a.zig, std\n").file.header;
    assert.deepEqual(h?.allowedImports, ["a.zig", "std"]);
  });

  it("Z4: imports: none allows no specifier", () => {
    assert.deepEqual(read("//! module: [[x-widgets]]\n//! imports: none\n").file.header?.allowedImports, []);
  });

  it("Z5: a malformed header tag gives one malformed-tag finding at the file line of that tag line", () => {
    const r = read("\n//! module: [[x-widgets]]\n//! Prose line.\n//! boundary: maybe\n\npub fn build() void {}\n");
    assert.equal(r.problems.length, 1);
    assert.equal(r.problems[0]!.rule, "malformed-tag");
    assert.equal(r.problems[0]!.file, FILE);
    assert.equal(r.problems[0]!.line, 4);
  });

  it("Z6: //! lines after the first declaration are not the header", () => {
    const r = read("pub fn build() void {}\n\n//! module: [[x-late]]\n//! boundary: pure\n");
    assert.equal(r.file.header, undefined);
  });

  it("Z6: a late //! block does not change the real header", () => {
    const r = read("//! module: [[x-widgets]]\n\npub fn build() void {}\n\n//! boundary: pure\n//! imports: evil.zig\n");
    assert.equal(r.file.header?.module, "x-widgets");
    assert.equal(r.file.header?.pure, false);
    assert.deepEqual(r.file.header?.allowedImports, []);
  });
});

describe("Z7-Z12: declarations", () => {
  it("Z7: pub fn, pub const and pub var give exported symbols at their declaration line", () => {
    const r = read("// top\n\npub fn build(n: u32) void {}\npub const Limit = 3;\n\npub var counter: u32 = 0;\n");
    assert.deepEqual(
      r.symbols.map((s) => [s.symbol, s.exported, s.line]),
      [
        ["build", true, 3],
        ["Limit", true, 4],
        ["counter", true, 6],
      ],
    );
    assert.ok(r.symbols.every((s) => s.file === FILE));
    assert.deepEqual(r.symbols.map((s) => s.id), r.symbols.map((s) => `${FILE}#${s.symbol}`));
  });

  it("Z8: fn, const and var without pub give symbols that are not exported", () => {
    const r = read("fn helper() void {}\nconst limit = 3;\nvar counter: u32 = 0;\n");
    assert.deepEqual(
      r.symbols.map((s) => [s.symbol, s.exported, s.line]),
      [
        ["helper", false, 1],
        ["limit", false, 2],
        ["counter", false, 3],
      ],
    );
  });

  const qualified: [string, string, boolean][] = [
    ["pub inline fn fast() void {}", "fast", true],
    ["pub export fn entry() void {}", "entry", true],
    ['pub extern "c" fn puts(s: [*:0]const u8) c_int;', "puts", true],
    ["pub noinline fn slow() void {}", "slow", true],
    ["pub threadlocal var scratch: u32 = 0;", "scratch", true],
    ["export fn callback() void {}", "callback", false],
  ];
  for (const [line, name, pub] of qualified) {
    it(`Z9: qualifiers keep the declaration (${line})`, () => {
      const r = read(`const before = 1;\n${line}\n`);
      const s = r.symbols.find((x) => x.symbol === name);
      assert.ok(s !== undefined, `symbols: ${names(`const before = 1;\n${line}\n`)}`);
      assert.equal(s.line, 2);
      // `export fn` without pub: only presence is specified.
      if (pub) assert.equal(s.exported, true);
    });
  }

  it("Z10: only top-level declarations count, even with wrong indentation", () => {
    const source = [
      "pub const Config = struct {",
      "const inner = 1;",
      "fn method() void {",
      "const local = 2;",
      "var v = 3;",
      "}",
      "pub fn nested() void {}",
      "};",
      "pub fn run() void {",
      "const x = 1;",
      "var y = 2;",
      "fn closure() void {}",
      "if (x == 1) {",
      "const z = 3;",
      "}",
      "}",
      'test "uses config" {',
      "const t = 1;",
      "}",
      "comptime {",
      "const c = 1;",
      "}",
      "pub const After = 1;",
      "",
    ].join("\n");
    assert.deepEqual(names(source), ["Config", "run", "After"]);
    assert.equal(read(source).symbols.find((s) => s.symbol === "After")!.line, 23);
  });

  it("Z10: a one-line body with a nested const gives only the function", () => {
    assert.deepEqual(names("pub fn f() void { const x = 1; }\npub fn g() void {}\n"), ["f", "g"]);
  });

  it("Z11: braces in strings, char literals, line comments and multiline strings do not open a scope", () => {
    const source = [
      'const a = "{";',
      "const b = '{';",
      "const c = '\\'';",
      "const d = 1; // {",
      "const e =",
      "    \\\\{ {",
      "    \\\\{",
      ";",
      'const f = "\\"{";',
      "pub fn after() void {}",
      "",
    ].join("\n");
    assert.deepEqual(names(source), ["a", "b", "c", "d", "e", "f", "after"]);
  });

  it("Z11: closing braces in strings, char literals, line comments and multiline strings do not end a scope", () => {
    const source = [
      "pub fn f() void {",
      '    const s = "}";',
      "    const c = '}';",
      "    // } }",
      "    const m =",
      "        \\\\}}",
      "    ;",
      "    const inner = 1;",
      "}",
      "pub fn after() void {}",
      "",
    ].join("\n");
    assert.deepEqual(names(source), ["f", "after"]);
  });

  it("Z12: test, comptime and usingnamespace give no symbol, and later declarations still count", () => {
    const source = [
      'test "builds a widget" {',
      "}",
      "test {",
      "}",
      "comptime {",
      "}",
      'usingnamespace @import("std");',
      "pub usingnamespace struct {};",
      "pub fn real() void {}",
      "",
    ].join("\n");
    assert.deepEqual(names(source), ["real"]);
  });
});

describe("Z13-Z17: doc comments", () => {
  it("Z13: /// lines directly before a declaration give its tags in source order", () => {
    const source = "/// Builds one.\n/// owns: [[x-widgets-build]]\n/// post: returns a widget.\npub fn build() void {}\n";
    assert.deepEqual(tagsOf(source, "build"), [
      { kind: "owns", topic: "x-widgets-build" },
      { kind: "post", text: "returns a widget." },
    ]);
  });

  it("Z13: tags work on const and var declarations too, and do not leak to the next declaration", () => {
    const source = "/// owns: [[x-widgets-limit]]\npub const Limit = 3;\npub const Other = 4;\n";
    assert.deepEqual(tagsOf(source, "Limit"), [{ kind: "owns", topic: "x-widgets-limit" }]);
    assert.deepEqual(tagsOf(source, "Other"), []);
  });

  it("Z14: a blank line between the /// lines and the declaration detaches them", () => {
    assert.deepEqual(tagsOf("/// owns: [[x-widgets-build]]\n\npub fn build() void {}\n", "build"), []);
  });

  it("Z14: a // comment between the /// lines and the declaration detaches them", () => {
    assert.deepEqual(tagsOf("/// owns: [[x-widgets-build]]\n// note\npub fn build() void {}\n", "build"), []);
  });

  it("Z15: a malformed tag in a /// block gives one malformed-tag finding at its file line", () => {
    const source = "const before = 1;\n\n/// Builds one.\n/// owns: [[x-widgets-build]]\n/// boundary: maybe\npub fn build() void {}\n";
    const r = read(source);
    assert.equal(r.problems.length, 1);
    assert.equal(r.problems[0]!.rule, "malformed-tag");
    assert.equal(r.problems[0]!.file, FILE);
    assert.equal(r.problems[0]!.line, 5);
  });

  it("Z15: a malformed owns topic is reported at the line of the owns tag", () => {
    const r = read("/// owns: not-a-topic\npub fn build() void {}\n");
    assert.deepEqual(r.problems.map((p) => [p.rule, p.line]), [["malformed-tag", 1]]);
  });

  it("Z16: //// is a plain comment: it gives no tags and no finding", () => {
    const r = read("//// owns: [[x-widgets-build]]\n//// boundary: maybe\npub fn build() void {}\n");
    assert.deepEqual(r.symbols[0]!.tags, []);
    assert.deepEqual(r.problems, []);
  });

  it("Z16: a //// line beside a real doc block adds nothing to it", () => {
    const source = "//// owns: [[x-widgets-fake]]\n/// owns: [[x-widgets-real]]\npub fn build() void {}\n";
    assert.deepEqual(tagsOf(source, "build"), [{ kind: "owns", topic: "x-widgets-real" }]);
  });

  it("Z16: a //// line between a doc block and its declaration is a plain comment, so it detaches the block", () => {
    assert.deepEqual(tagsOf("/// owns: [[x-widgets-build]]\n//// plain\npub fn build() void {}\n", "build"), []);
  });

  it("Z17: prose lines and unknown keys are ignored, with no finding", () => {
    const source = [
      "/// Builds a widget. Note: this is prose.",
      "/// See also: the manual",
      "/// note: braces { and } in prose",
      "/// returns: a widget",
      "/// owns: [[x-widgets-build]]",
      "/// url: https://example.com/a",
      "pub fn build() void {}",
      "",
    ].join("\n");
    const r = read(source);
    assert.deepEqual(r.problems, []);
    assert.deepEqual(tagsOf(source, "build"), [{ kind: "owns", topic: "x-widgets-build" }]);
  });
});

describe("Z18-Z20: imports", () => {
  it("Z18: @import of a file and of std are imports at their lines", () => {
    const r = read('const std = @import("std");\n\nconst store = @import("x.zig");\n');
    assert.deepEqual(
      r.file.imports.map((i) => [i.specifier, i.line]),
      [
        ["std", 1],
        ["x.zig", 3],
      ],
    );
    assert.ok(r.file.imports.every((i) => i.typeOnly === false));
  });

  it("Z19: every @import counts, in expressions, fn bodies, structs and test blocks", () => {
    const source = [
      'const T = @import("a.zig").Thing;',
      "pub fn run() void {",
      '    const b = @import("b.zig");',
      "}",
      "const S = struct {",
      '    const c = @import("c.zig");',
      "};",
      'test "t" {',
      '    const d = @import("d.zig");',
      "}",
      "comptime {",
      '    _ = @import("e.zig");',
      "}",
      'pub const U = @import("f.zig").g(@import("h.zig"));',
      "",
    ].join("\n");
    assert.deepEqual(
      read(source).file.imports.map((i) => [i.specifier, i.line]),
      [
        ["a.zig", 1],
        ["b.zig", 3],
        ["c.zig", 6],
        ["d.zig", 9],
        ["e.zig", 12],
        ["f.zig", 14],
        ["h.zig", 14],
      ],
    );
  });

  it("Z20: @import text in strings, comments, doc comments and multiline strings is not an import", () => {
    const source = [
      '// const a = @import("commented.zig");',
      '/// uses @import("doc.zig")',
      'const s = "@import(\\"instring.zig\\")";',
      "const m =",
      '    \\\\@import("multi.zig")',
      ";",
      'const real = @import("real.zig");',
      "",
    ].join("\n");
    assert.deepEqual(read(source).file.imports.map((i) => [i.specifier, i.line]), [["real.zig", 7]]);
  });

  it("Z20: @import text in a //! header line is not an import", () => {
    const r = read('//! module: [[x-widgets]]\n//! see @import("header.zig")\nconst real = @import("real.zig");\n');
    assert.deepEqual(r.file.imports.map((i) => i.specifier), ["real.zig"]);
  });
});

describe("Z24: bad input", () => {
  const cases: [string, string][] = [
    ["empty file", ""],
    ["only comments", "// one\n/// two\n//! three\n//// four\n"],
    ["only blank lines", "\n\n\n"],
    ["unbalanced open braces", "pub fn f() void {\n    if (x) {\n"],
    ["unbalanced close braces", "}\n}\n}\npub fn g() void {}\n"],
    ["unterminated string", 'const s = "abc\npub fn g() void {}\n'],
    ["unterminated string at end", 'const s = "abc'],
    ["unterminated char literal", "const c = '\npub fn g() void {}\n"],
    ["lone quote", "'"],
    ["unterminated @import", 'const x = @import("a.zig\n'],
    ["@import without close", 'const x = @import("a.zig"'],
    ["doc comment at end of file", "/// owns: [[x-widgets-build]]"],
    ["header only", "//! module: [[x-widgets]]"],
    ["control characters", "\u0000\u0001\u0002 pub fn\n"],
    ["keyword only", "pub"],
    ["pub fn without a name", "pub fn (\n"],
  ];
  for (const [name, source] of cases) {
    it(`Z24: never throws on ${name}`, () => {
      const r = extractZigRecords("src/odd.zig", source);
      assert.equal(r.file.file, "src/odd.zig");
      assert.ok(Array.isArray(r.symbols));
      assert.ok(Array.isArray(r.problems));
    });
  }

  it("Z24: an empty file and a file of only comments give no symbols, imports or problems", () => {
    for (const source of ["", "// a\n/// b\n"]) {
      const r = extractZigRecords("src/odd.zig", source);
      assert.deepEqual([r.symbols, r.file.imports, r.problems], [[], [], []]);
    }
  });
});
