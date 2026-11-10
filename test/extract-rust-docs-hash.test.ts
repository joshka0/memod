import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FILE, find, hashOf, lines, read, tagsOf } from "./rust-support.ts";

describe("R16-R21: doc comments", () => {
  it("R16: /// lines directly before an item give its tags in source order, on fn, struct and const alike", () => {
    const source = lines(
      "/// Builds one.",
      "/// owns: [[x-widgets-build]]",
      "/// post: returns a widget.",
      "pub fn build() {}",
      "/// owns: [[x-widgets-shape]]",
      "pub struct Shape;",
      "/// owns: [[x-widgets-limit]]",
      "pub const LIMIT: u32 = 3;",
      "pub const OTHER: u32 = 4;",
    );
    assert.deepEqual(tagsOf(source, "build"), [{ kind: "owns", topic: "x-widgets-build" }, { kind: "post", text: "returns a widget." }]);
    assert.deepEqual(tagsOf(source, "Shape"), [{ kind: "owns", topic: "x-widgets-shape" }]);
    assert.deepEqual(tagsOf(source, "LIMIT"), [{ kind: "owns", topic: "x-widgets-limit" }]);
    assert.deepEqual(tagsOf(source, "OTHER"), []);
  });

  it("R17: attribute lines between the /// lines and the item keep the tags, and the symbol line is the keyword line", () => {
    const source = lines("/// owns: [[x-widgets-shape]]", "#[derive(Debug)]", "#[inline]", "#[cfg(feature = \"serde\")]", "pub struct Shape;");
    assert.deepEqual(tagsOf(source, "Shape"), [{ kind: "owns", topic: "x-widgets-shape" }]);
    assert.equal(find(source, "Shape")?.line, 5);
  });

  const detached: [string, string[]][] = [
    ["a blank line", ["/// owns: [[x-widgets-build]]", "", "pub fn build() {}"]],
    ["a // line", ["/// owns: [[x-widgets-build]]", "// note", "pub fn build() {}"]],
    ["a blank line before the attributes", ["/// owns: [[x-widgets-build]]", "", "#[inline]", "pub fn build() {}"]],
    ["a // line before the attributes", ["/// owns: [[x-widgets-build]]", "// note", "#[inline]", "pub fn build() {}"]],
    ["a // line between the attributes and the item", ["/// owns: [[x-widgets-build]]", "#[inline]", "// note", "pub fn build() {}"]],
  ];
  for (const [name, source] of detached)
    it(`R18: ${name} between the /// lines and the item detaches them`, () => {
      assert.deepEqual(tagsOf(lines(...source), "build"), []);
    });

  it("R19: a malformed tag in a /// block gives one malformed-tag finding at its file line, also above attributes", () => {
    const r = read(lines("pub fn before() {}", "", "/// Builds one.", "/// owns: [[x-widgets-build]]", "/// boundary: maybe", "#[inline]", "pub fn build() {}"));
    assert.equal(r.problems.length, 1);
    assert.equal(r.problems[0]!.rule, "malformed-tag");
    assert.equal(r.problems[0]!.file, FILE);
    assert.equal(r.problems[0]!.line, 5);
  });

  it("R19: a malformed owns topic is reported at the line of the owns tag", () => {
    assert.deepEqual(read("/// owns: not-a-topic\npub fn build() {}\n").problems.map((p) => [p.rule, p.line]), [["malformed-tag", 1]]);
  });

  it("R20: //// is a plain comment: no tags, no finding, and it detaches a doc block above it", () => {
    const r = read(lines("//// owns: [[x-widgets-build]]", "//// boundary: maybe", "pub fn build() {}"));
    assert.deepEqual(r.symbols[0]!.tags, []);
    assert.deepEqual(r.problems, []);
    assert.deepEqual(tagsOf(lines("/// owns: [[x-widgets-build]]", "//// plain", "pub fn build() {}"), "build"), []);
    assert.deepEqual(tagsOf(lines("//// owns: [[x-widgets-fake]]", "/// owns: [[x-widgets-real]]", "pub fn build() {}"), "build"), [{ kind: "owns", topic: "x-widgets-real" }]);
  });

  it("R20: /** */ doc blocks give no tags and no finding", () => {
    const source = lines("/** owns: [[x-widgets-build]] */", "pub fn build() {}", "/**", " * owns: [[x-widgets-make]]", " * boundary: maybe", " */", "pub fn make() {}");
    const r = read(source);
    assert.deepEqual(r.symbols.map((s) => s.tags), [[], []]);
    assert.deepEqual(r.problems, []);
  });

  it("R21: prose lines and unknown keys are ignored, with no finding", () => {
    const source = lines(
      "/// Builds a widget. Note: this is prose.",
      "/// See also: the manual",
      "/// note: braces { and } in prose",
      "/// returns: a widget",
      "/// owns: [[x-widgets-build]]",
      "/// url: https://example.com/a",
      "pub fn build() {}",
    );
    assert.deepEqual(read(source).problems, []);
    assert.deepEqual(tagsOf(source, "build"), [{ kind: "owns", topic: "x-widgets-build" }]);
  });
});

/** `balance` carries `verified: ledger-proof`. Parts can change around and inside it. */
function ledger(p: { doc?: string; above?: string; attr?: string; body?: string; sig?: string; tail?: string; before?: string } = {}): string {
  return lines(
    p.before ?? "pub fn earlier() {}",
    "",
    "/// owns: [[x-books-net-position]]",
    "/// verified: ledger-proof",
    ...(p.doc === undefined ? [] : [p.doc]),
    ...(p.above === undefined ? [] : [p.above]),
    ...(p.attr === undefined ? [] : [p.attr]),
    p.sig ?? "pub fn balance(deposits: &[i64], fees: &[i64]) -> i64 {",
    p.body ?? '    let label = "net";\n    let total: i64 = deposits.iter().sum();\n    total - fees.iter().sum::<i64>()',
    "}",
    "",
    p.tail ?? "pub fn later() {}",
  );
}
const balanceHash = (source: string) => hashOf(source, "balance");

describe("R22-R25: code hash", () => {
  it("R22: an item with a verified: tag carries codeHash, other items none, and there is no finding", () => {
    const source = lines(
      "/// owns: [[x-books-net-position]]",
      "/// verified: ledger-proof",
      "pub fn balance() -> i64 { 1 }",
      "/// owns: [[x-books-entry-tally]]",
      "pub fn audit() -> usize { 2 }",
      "pub fn bare() {}",
      "/// verified: ledger-proof",
      "pub struct Ledger;",
    );
    const r = read(source);
    assert.deepEqual(r.problems, []);
    assert.match(find(source, "balance")!.codeHash ?? "", /^[0-9a-f]+$/);
    assert.match(find(source, "Ledger")!.codeHash ?? "", /^[0-9a-f]+$/);
    assert.equal(find(source, "audit")!.codeHash, undefined);
    assert.equal(find(source, "bare")!.codeHash, undefined);
    assert.ok(!("codeHash" in find(source, "audit")!));
  });

  const unchanged: [string, string][] = [
    ["prose is added to the doc comment", ledger({ doc: "/// Returns the net position in cents." })],
    ["another tag is added to the doc comment", ledger({ doc: "/// post: returns cents" })],
    ["a plain comment or blank line stands above the doc comment", ledger({ before: "// ledger helpers\n\n\npub fn earlier() {}" })],
    ["an attribute line is added", ledger({ attr: "#[inline]" })],
    ["the item before it changes", ledger({ before: "pub fn earlier(x: u8) -> u8 { x + 1 }" })],
    ["the item after it changes", ledger({ tail: "pub fn later() -> u8 { 7 }\npub struct Added;" })],
  ];
  for (const [name, source] of unchanged)
    it(`R23: the hash stays the same when ${name}`, () => {
      assert.notEqual(source, ledger());
      assert.equal(balanceHash(source), balanceHash(ledger()));
      assert.notEqual(balanceHash(source), undefined);
    });

  const changed: [string, string][] = [
    ["a parameter type", ledger({ sig: "pub fn balance(deposits: &[i64], fees: &[i32]) -> i64 {" })],
    ["the return type", ledger({ sig: "pub fn balance(deposits: &[i64], fees: &[i64]) -> i128 {" })],
    ["the name in the signature", ledger({ sig: "pub fn balanced(deposits: &[i64], fees: &[i64]) -> i64 {" })],
    ["pub(crate) for pub", ledger({ sig: "pub(crate) fn balance(deposits: &[i64], fees: &[i64]) -> i64 {" })],
    ["a body character", ledger({ body: '    let label = "net";\n    let total: i64 = deposits.iter().sum();\n    total + fees.iter().sum::<i64>()' })],
    [
      "the last character of the last body line",
      ledger({ body: '    let label = "net";\n    let total: i64 = deposits.iter().sum();\n    total - fees.iter().sum::<i32>()' }),
    ],
    ["a string in the body", ledger({ body: '    let label = "nex";\n    let total: i64 = deposits.iter().sum();\n    total - fees.iter().sum::<i64>()' })],
    ["a body line removed", ledger({ body: '    let total: i64 = deposits.iter().sum();\n    total - fees.iter().sum::<i64>()' })],
  ];
  for (const [name, source] of changed)
    it(`R24: the hash changes when one character changes: ${name}`, () => {
      assert.notEqual(balanceHash(source), balanceHash(ledger()));
    });

  /** [name, item text with verified tag, text swapped in to change the item, text after the item that must not matter]. */
  const whole: [string, string, [string, string]][] = [
    [
      "a fn with a where clause over several lines",
      "pub fn merge<T, U>(a: T, b: U) -> T\nwhere\n    T: Clone,\n    U: Copy,\n{\n    a.clone()\n}",
      ["U: Copy", "U: Send"],
    ],
    ["the body of a fn with a where clause", "pub fn merge<T>(a: T) -> T\nwhere\n    T: Clone,\n{\n    a.clone()\n}", ["a.clone()", "a.cloned()"]],
    ["a unit struct", "pub struct Ledger;", ["Ledger", "Ledgers"]],
    ["a tuple struct", "pub struct Ledger(u32);", ["u32", "u64"]],
    ["a struct with fields", "pub struct Ledger {\n    pub total: u32,\n}", ["total", "totals"]],
    ["a const with a struct literal", "pub const LIMIT: Limits = Limits { a: 1 };", ["a: 1", "a: 2"]],
    ["a const with an array", "pub const SIZES: [u32; 3] = [1, 2, 3];", ["2, 3", "2, 4"]],
    ["a fn body with nested braces", "pub fn nest(x: u32) -> u32 {\n    if x > 1 {\n        for i in 0..x {\n            if i == 2 { return 9; }\n        }\n    }\n    0\n}", ["return 9", "return 8"]],
  ];
  for (const [name, item, [from, to]] of whole)
    it(`R25: the hash covers the whole item: ${name}`, () => {
      const source = (text: string, next = "pub fn next() {}") => lines("/// owns: [[x-books-net-position]]", "/// verified: ledger-proof", text, next);
      const hash = (text: string) => read(text).symbols.find((s) => s.tags.some((t) => t.kind === "verified"))?.codeHash;
      assert.equal(item.split(from).length - 1, 1);
      assert.match(hash(source(item)) ?? "", /^[0-9a-f]+$/);
      assert.match(hash(source(item.replace(from, to))) ?? "", /^[0-9a-f]+$/);
      assert.notEqual(hash(source(item.replace(from, to))), hash(source(item)));
      assert.equal(hash(source(item, "pub fn next() { 1 }")), hash(source(item)));
    });
});
