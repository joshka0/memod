import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FILE, find, lines, names, read } from "./rust-support.ts";

describe("R1-R5: file header", () => {
  it("R1: leading //! lines with module: give a header, after blank lines, a licence, and #![...] lines", () => {
    const r = read(
      lines(
        "// Copyright 2026 Example Ltd.",
        "// Licensed under the MIT licence.",
        "",
        "#![allow(dead_code)]",
        "#![deny(missing_docs)]",
        "",
        "//! Widgets for the store.",
        "//! module: [[x-widgets]]",
        "//! premise: 55+1",
        "",
        "pub fn build() {}",
      ),
    );
    assert.ok(r.file.header !== undefined);
    assert.equal(r.file.header.module, "x-widgets");
    assert.deepEqual(r.file.header.tags.filter((t) => t.kind === "premise"), [{ kind: "premise", ref: "55+1" }]);
    assert.equal(r.file.file, FILE);
    assert.deepEqual(r.problems, []);
  });

  it("R1: a header that starts on line 1 works, and header lines are not the doc comment of the first item", () => {
    const r = read(lines("//! module: [[x-widgets]]", "pub fn build() {}", "/// owns: [[x-widgets-build]]", "pub fn make() {}"));
    assert.equal(r.file.header?.module, "x-widgets");
    assert.deepEqual(find(lines("//! module: [[x-widgets]]", "pub fn build() {}"), "build")?.tags, []);
    assert.deepEqual(r.symbols.find((s) => s.symbol === "make")?.tags, [{ kind: "owns", topic: "x-widgets-build" }]);
  });

  it("R2: //! lines without module: give no header", () => {
    assert.equal(read("//! Just prose about the widgets.\n\npub fn build() {}\n").file.header, undefined);
    assert.equal(read("//! boundary: pure\n//! owns: [[x-widgets]]\n\npub fn build() {}\n").file.header, undefined);
    assert.equal(read("pub fn build() {}\n").file.header, undefined);
    assert.equal(read("// module: [[x-widgets]]\npub fn build() {}\n").file.header, undefined);
  });

  it("R3: boundary: pure sets the header pure, and imports: lists the allowed use paths in order", () => {
    const h = read(lines("//! module: [[x-widgets]]", "//! boundary: pure", "//! imports: crate::a::b::C, std::fmt")).file.header;
    assert.equal(h?.pure, true);
    assert.deepEqual(h?.allowedImports, ["crate::a::b::C", "std::fmt"]);
  });

  it("R3: boundary: io, a missing boundary tag and imports: none leave the header impure with no allowed import", () => {
    assert.equal(read("//! module: [[x-widgets]]\n//! boundary: io\n").file.header?.pure, false);
    const h = read("//! module: [[x-widgets]]\n//! imports: none\n").file.header;
    assert.equal(h?.pure, false);
    assert.deepEqual(h?.allowedImports, []);
  });

  it("R4: a malformed header tag gives one malformed-tag finding at the file line of that tag line", () => {
    const r = read(lines("// licence", "", "#![allow(dead_code)]", "//! module: [[x-widgets]]", "//! Prose line.", "//! boundary: maybe", "", "pub fn build() {}"));
    assert.equal(r.problems.length, 1);
    assert.equal(r.problems[0]!.rule, "malformed-tag");
    assert.equal(r.problems[0]!.file, FILE);
    assert.equal(r.problems[0]!.line, 6);
  });

  it("R5: //! lines after the first item are not the header", () => {
    assert.equal(read("pub fn build() {}\n\n//! module: [[x-late]]\n//! boundary: pure\n").file.header, undefined);
  });

  it("R5: a late //! block does not change the real header", () => {
    const r = read("//! module: [[x-widgets]]\n\npub fn build() {}\n\n//! boundary: pure\n//! imports: evil\n");
    assert.equal(r.file.header?.module, "x-widgets");
    assert.equal(r.file.header?.pure, false);
    assert.deepEqual(r.file.header?.allowedImports, []);
    assert.deepEqual(r.problems, []);
  });
});

describe("R6-R9: items, export and type-only", () => {
  it("R6: each top-level item keyword gives one symbol at the line of its keyword line", () => {
    const r = read(
      lines(
        "// top",
        "",
        "pub fn build(n: u32) {}",
        "const LIMIT: u32 = 3;",
        'static NAME: &str = "w";',
        "#[derive(Debug)]",
        "#[derive(Clone)]",
        "struct Widget;",
        "enum Kind { A, B }",
        "union Bits { a: u32, b: f32 }",
        "trait Draw {}",
        "type Id = u64;",
        "fn helper(",
        "    a: u32,",
        ") {}",
      ),
    );
    assert.deepEqual(
      r.symbols.map((s) => [s.symbol, s.line]),
      [["build", 3], ["LIMIT", 4], ["NAME", 5], ["Widget", 8], ["Kind", 9], ["Bits", 10], ["Draw", 11], ["Id", 12], ["helper", 13]],
    );
    assert.deepEqual(r.symbols.map((s) => s.id), r.symbols.map((s) => `${FILE}#${s.symbol}`));
    assert.ok(r.symbols.every((s) => s.file === FILE));
  });

  it("R7: pub in any form exports, no pub does not", () => {
    const r = read(
      lines("pub fn a() {}", "pub(crate) fn b() {}", "pub(super) fn c() {}", "pub(in crate::inner) fn d() {}", "fn e() {}", "pub struct F;", "struct G;", "pub(crate) const H: u32 = 1;", "const I: u32 = 1;"),
    );
    assert.deepEqual(
      r.symbols.map((s) => [s.symbol, s.exported]),
      [["a", true], ["b", true], ["c", true], ["d", true], ["e", false], ["F", true], ["G", false], ["H", true], ["I", false]],
    );
  });

  const qualified: [string, string, boolean][] = [
    ["pub async fn fetch() {}", "fetch", true],
    ["pub const fn size() -> usize { 1 }", "size", true],
    ["pub unsafe fn raw() {}", "raw", true],
    ['pub extern "C" fn entry() {}', "entry", true],
    ["pub const unsafe fn both() {}", "both", true],
    ["pub static mut COUNTER: u32 = 0;", "COUNTER", true],
    ['pub unsafe extern "C" fn callback() {}', "callback", true],
    ["pub(crate) async fn quiet() {}", "quiet", true],
    ["pub unsafe trait Marker {}", "Marker", true],
    ["async fn private_fetch() {}", "private_fetch", false],
    ["const fn private_size() -> usize { 1 }", "private_size", false],
  ];
  for (const [item, name, exported] of qualified)
    it(`R8: qualifiers keep the item (${item})`, () => {
      const r = read(lines("const BEFORE: u32 = 1;", item));
      assert.deepEqual(r.symbols.map((s) => s.symbol), ["BEFORE", name]);
      assert.equal(r.symbols[1]!.line, 2);
      assert.equal(r.symbols[1]!.exported, exported);
    });

  it("R9: struct, enum, union, trait and type are type-only; fn, const and static are not", () => {
    const r = read(lines("pub struct A;", "pub enum B {}", "pub union C { x: u32 }", "pub trait D {}", "pub type E = u8;", "pub fn f() {}", "pub const G: u8 = 1;", "pub static H: u8 = 1;"));
    assert.deepEqual(
      r.symbols.map((s) => [s.symbol, s.typeOnly === true]),
      [["A", true], ["B", true], ["C", true], ["D", true], ["E", true], ["f", false], ["G", false], ["H", false]],
    );
  });
});

describe("R10-R12: macros and nesting", () => {
  it("R10: macro_rules! gives a symbol, exported only when #[macro_export] is among its attribute lines", () => {
    const source = lines(
      "/// owns: [[x-ledger-macro]]",
      "#[macro_export]",
      "macro_rules! ledger { ($x:expr) => { $x }; }",
      "macro_rules! private_helper {",
      "fn inside_macro() {}",
      "    () => {};",
      "}",
      "#[allow(unused_macros)]",
      "#[macro_export]",
      "macro_rules! both { () => {}; }",
      "#[macro_export]",
      "#[allow(unused_macros)]",
      "macro_rules! other_order { () => {}; }",
      "#[macro_export(local_inner_macros)]",
      "macro_rules! local { () => {}; }",
      "#[allow(unused_macros)]",
      "macro_rules! unexported { () => {}; }",
    );
    const r = read(source);
    assert.deepEqual(
      r.symbols.map((s) => [s.symbol, s.exported, s.line]),
      [["ledger", true, 3], ["private_helper", false, 4], ["both", true, 10], ["other_order", true, 13], ["local", true, 15], ["unexported", false, 17]],
    );
    assert.deepEqual(find(source, "ledger")?.tags, [{ kind: "owns", topic: "x-ledger-macro" }]);
  });

  it("R11: fns in impl, trait, inline mod, #[cfg(test)] mod and fn bodies give no symbol, also at column 0", () => {
    const source = lines(
      "pub struct Widget {",
      "pub size: u32,",
      "}",
      "impl Widget {",
      "pub fn new() -> Self { Widget { size: 1 } }",
      "fn private(&self) {}",
      "const INNER: u32 = 1;",
      "}",
      "pub trait Draw {",
      "fn draw(&self);",
      "fn default_impl(&self) {}",
      "type Output;",
      "const ID: u32;",
      "}",
      "mod inner {",
      "pub fn in_mod() {}",
      "pub struct InMod;",
      "}",
      "#[cfg(test)]",
      "mod tests {",
      "use super::*;",
      "fn it_works() {}",
      "#[test]",
      "fn test_one() {}",
      "}",
      "pub fn run() {",
      "const LOCAL: u32 = 1;",
      "fn nested() {}",
      "struct Tmp;",
      "if true {",
      "fn deeper() {}",
      "}",
      "}",
      "pub fn after() {}",
    );
    assert.deepEqual(names(source), ["Widget", "Draw", "run", "after"]);
    assert.equal(find(source, "after")?.line, 34);
  });

  it("R11: a one-line fn body with a nested item gives only the fn", () => {
    assert.deepEqual(names("pub fn f() { const X: u32 = 1; }\npub fn g() {}\n"), ["f", "g"]);
  });

  it("R12: impl, mod, use, extern crate and const _ give no symbol, and later items still count", () => {
    const source = lines(
      "use std::fmt;",
      "pub use crate::a::B;",
      "pub(crate) use crate::c::D;",
      "extern crate alloc;",
      "mod declared;",
      "pub mod open;",
      "mod inline { }",
      "impl Widget {}",
      "impl<T> Draw for T {}",
      "const _: () = assert!(true);",
      "const _: u32 = 1;",
      "pub fn real() {}",
    );
    assert.deepEqual(names(source), ["real"]);
    assert.equal(find(source, "real")?.line, 12);
  });
});
