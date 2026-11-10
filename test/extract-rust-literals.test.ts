import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extractRustRecords } from "../src/extract-rust.pure.ts";
import { find, lines, names } from "./rust-support.ts";

describe("R13-R15: literals and comments do not change the depth", () => {
  const literals = ['"%"', 'b"%"', 'r"%"', 'r#"%"#', 'br##"%"##', "'%'", 'r#"a "quoted" %"#', '"escaped \\" %"', "[\"%\", '%']"];
  const comments = ["// %", "/* % */", "/* /* % */ */", "/* outer /* inner */ % */"];

  for (const lit of literals)
    it(`R13: a brace inside ${lit.replace("%", "{")} does not open a scope, nor does a closing brace end one`, () => {
      const open = `const A: &str = ${lit.replaceAll("%", "{")};\npub fn after() {}\n`;
      assert.deepEqual(names(open), ["A", "after"]);
      const close = `pub fn f() {\n    let a = ${lit.replaceAll("%", "}")};\nconst INNER: u32 = 2;\n}\npub fn after() {}\n`;
      assert.deepEqual(names(close), ["f", "after"]);
    });

  for (const c of comments)
    it(`R13: a brace inside the comment ${c.replace("%", "{")} does not open a scope, nor does a closing brace end one`, () => {
      assert.deepEqual(names(`const A: u32 = 1; ${c.replace("%", "{")}\npub fn after() {}\n`), ["A", "after"]);
      assert.deepEqual(names(`pub fn f() {\n    let a = 1; ${c.replace("%", "}")}\nconst INNER: u32 = 2;\n}\npub fn after() {}\n`), ["f", "after"]);
    });

  for (const quote of ["'\\''", "'\\\\'", "'\\u{1F600}'"])
    it(`R13: the char literal ${quote} ends where it ends, so a '{' or '}' after it on the line is a literal too`, () => {
      assert.deepEqual(names(`const A: [char; 2] = [${quote}, '{'];\npub fn after() {}\n`), ["A", "after"]);
      assert.deepEqual(names(`pub fn f() {\n    let a = [${quote}, '}'];\nconst INNER: u32 = 2;\n}\npub fn after() {}\n`), ["f", "after"]);
    });

  it("R14: a lifetime is not a char literal, so the code after it is read as code", () => {
    const source = lines(
      "pub fn pick<'a>(x: &'a str, y: &'a str) -> &'a str {",
      "    x",
      "}",
      "pub struct Holder<'a> { text: &'a str }",
      "pub static NAME: &'static str = \"w\";",
      "impl<'a, 'b: 'a> Holder<'a> {",
      "fn method(&self) {}",
      "}",
      "pub fn after<'a, T: 'a>(t: &'a T) where T: 'static {}",
      "pub fn last() {}",
    );
    assert.deepEqual(names(source), ["pick", "Holder", "NAME", "after", "last"]);
    assert.equal(find(source, "last")?.line, 10);
  });

  it("R14: a lifetime and a char literal on one line are told apart", () => {
    assert.deepEqual(names("pub fn f<'a>(x: &'a str) -> char { 'x' }\npub fn g<'a>(c: &'a char) -> char { '{' }\npub fn h() {}\n"), ["f", "g", "h"]);
  });

  it("R15: a string that spans several lines hides neither the items after it nor holds items itself", () => {
    const source = lines(
      'pub const BANNER: &str = "first line {',
      "pub fn hidden_in_string() {}",
      'last line";',
      'pub const RAW: &str = r#"',
      "pub fn hidden_in_raw() {}",
      '{ "#;',
      'pub const FOLDED: &str = "one \\',
      "pub fn hidden_in_fold() {}",
      '       two";',
      "pub fn after() {}",
    );
    assert.deepEqual(names(source), ["BANNER", "RAW", "FOLDED", "after"]);
    assert.equal(find(source, "after")?.line, 10);
  });
});

describe("R38: the reader never throws on bad input", () => {
  const cases: [string, string][] = [
    ["empty file", ""],
    ["only comments", "// one\n/// two\n//! three\n//// four\n/* five */\n"],
    ["only blank lines", "\n\n\n"],
    ["unbalanced open braces", "pub fn f() {\n    if x {\n"],
    ["unbalanced close braces", "}\n}\n}\npub fn g() {}\n"],
    ["unterminated string", 'const S: &str = "abc\npub fn g() {}\n'],
    ["unterminated string at end", 'const S: &str = "abc'],
    ["backslash at end of string", 'const S: &str = "abc\\'],
    ["unterminated raw string", 'const S: &str = r##"abc "# {\n'],
    ["raw string prefix only", 'r#"'],
    ["unterminated block comment", "pub fn f() {} /* open /* nested */\npub fn g() {}\n"],
    ["unterminated char literal", "const C: char = '\npub fn g() {}\n"],
    ["lone quote", "'"],
    ["escaped quote at end", "'\\"],
    ["use without semicolon", "use crate::a::b"],
    ["unterminated use group", "use crate::a::{b, c::{d,\n"],
    ["use with nothing", "use ;\nmod ;\n"],
    ["empty use group", "use crate::a::{};\nuse crate::{self};\n"],
    ["macro_rules without a name", "macro_rules!\n"],
    ["doc comment at end of file", "/// owns: [[x-widgets-build]]"],
    ["header only", "//! module: [[x-widgets]]"],
    ["control characters", "\u0000\u0001\u0002 pub fn\n"],
    ["keyword only", "pub"],
    ["pub fn without a name", "pub fn (\n"],
    ["astral characters", "pub fn f() { let c = '\u{1F600}'; let d = \"\u{1F600}{\"; }\npub fn g() {}\n"],
    ["CRLF line ends", "//! module: [[x-widgets]]\r\n\r\n/// owns: [[x-widgets-build]]\r\npub fn build() {}\r\n"],
  ];
  for (const [name, source] of cases)
    it(`R38: never throws on ${name}`, () => {
      const r = extractRustRecords("src/odd.rs", source);
      assert.equal(r.file.file, "src/odd.rs");
      assert.ok(Array.isArray(r.symbols));
      assert.ok(Array.isArray(r.problems));
      assert.ok(Array.isArray(r.file.imports));
    });

  it("R38: an empty file and a file of only comments give no symbols, imports or problems", () => {
    for (const source of ["", "// a\n/// b\n/* c */\n"]) {
      const r = extractRustRecords("src/odd.rs", source);
      assert.deepEqual([r.symbols, r.file.imports, r.problems], [[], [], []]);
      assert.equal(r.file.header, undefined);
    }
  });
});
