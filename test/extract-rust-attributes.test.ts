import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { find, hashOf, lines, names, read, tagsOf } from "./rust-support.ts";

const OWNS = [{ kind: "owns", topic: "x-widgets-shape" }];

describe("R17b: an attribute over several lines between the /// lines and the item", () => {
  it("R17b: keeps the tags, and the symbol line is the keyword line", () => {
    const source = lines("/// owns: [[x-widgets-shape]]", "#[derive(", "    Debug,", "    Clone,", ")]", "pub struct Shape;");
    assert.deepEqual(tagsOf(source, "Shape"), OWNS);
    assert.equal(find(source, "Shape")?.line, 6);
    assert.deepEqual(read(source).problems, []);
  });

  it("R17b: keeps the tags when mixed with one-line attributes, above and below it", () => {
    const source = lines(
      "/// owns: [[x-widgets-shape]]",
      "#[inline]",
      "#[derive(",
      "    Debug,",
      ")]",
      "#[must_use]",
      '#[cfg(feature = "serde")]',
      "#[cfg_attr(",
      '    feature = "serde",',
      "    derive(Serialize),",
      ")]",
      "pub struct Shape;",
    );
    assert.deepEqual(tagsOf(source, "Shape"), OWNS);
    assert.equal(find(source, "Shape")?.line, 12);
  });

  it("R17b: keeps the tags for a fn, a const and an enum, and the tags do not leak to the next item", () => {
    const source = lines(
      "/// owns: [[x-widgets-build]]",
      "#[cfg(all(",
      '    feature = "a",',
      '    feature = "b",',
      "))]",
      "pub fn build() {}",
      "/// owns: [[x-widgets-limit]]",
      "#[allow(",
      "    dead_code",
      ")]",
      "pub const LIMIT: u32 = 3;",
      "#[derive(",
      "    Debug,",
      ")]",
      "pub enum Kind { A }",
    );
    assert.deepEqual(tagsOf(source, "build"), [{ kind: "owns", topic: "x-widgets-build" }]);
    assert.deepEqual(tagsOf(source, "LIMIT"), [{ kind: "owns", topic: "x-widgets-limit" }]);
    assert.deepEqual(tagsOf(source, "Kind"), []);
    assert.deepEqual(names(source), ["build", "LIMIT", "Kind"]);
    assert.deepEqual([find(source, "build")?.line, find(source, "LIMIT")?.line, find(source, "Kind")?.line], [6, 11, 15]);
  });

  it("R17b: a doc line that ends with ]] (an owns tag) is not the end of an attribute, so the tags stay with their own item", () => {
    const source = lines("#[inline]", "pub fn build() {}", "/// owns: [[x-widgets-limit]]", "#[allow(", "    dead_code", ")]", "pub const LIMIT: u32 = 3;");
    assert.deepEqual(tagsOf(source, "LIMIT"), [{ kind: "owns", topic: "x-widgets-limit" }]);
    assert.deepEqual(tagsOf(source, "build"), []);
  });

  it("R17b: a malformed tag above a multi-line attribute is reported at its file line", () => {
    const r = read(lines("pub fn before() {}", "", "/// Shape.", "/// boundary: maybe", "#[derive(", "    Debug,", ")]", "pub struct Shape;"));
    assert.deepEqual(r.problems.map((p) => [p.rule, p.line]), [["malformed-tag", 4]]);
  });

  it("R17b: #[macro_export] is still seen beside a multi-line attribute, in either order", () => {
    const source = lines(
      "#[macro_export]",
      "#[allow(",
      "    unused_macros",
      ")]",
      "macro_rules! first { () => {}; }",
      "#[allow(",
      "    unused_macros",
      ")]",
      "#[macro_export]",
      "macro_rules! second { () => {}; }",
      "#[allow(",
      "    unused_macros",
      ")]",
      "macro_rules! third { () => {}; }",
    );
    assert.deepEqual(read(source).symbols.map((s) => [s.symbol, s.exported, s.line]), [["first", true, 5], ["second", true, 10], ["third", false, 14]]);
  });

  it("R17b: a line that ends with ] but has no #[ line above it is no attribute: the tags above it are not kept", () => {
    for (const closer of ["    Debug,\n)]", ")]", "values[0]", "]"]) {
      const source = `/// owns: [[x-widgets-shape]]\n${closer}\npub struct Shape;\n`;
      assert.deepEqual(tagsOf(source, "Shape"), [], JSON.stringify(closer));
      assert.equal(find(source, "Shape")?.line, source.split("\n").indexOf("pub struct Shape;") + 1);
    }
  });

  it("R17b: the same holds when a one-line attribute stands between the stray ] line and the item", () => {
    assert.deepEqual(tagsOf(lines("/// owns: [[x-widgets-shape]]", "    Debug,", ")]", "#[inline]", "pub fn Shape() {}"), "Shape"), []);
  });

  it("R17b: a stray ] line after an earlier item with attributes does not reach back to that item's #[", () => {
    const source = lines("#[derive(Debug)]", "pub struct Earlier;", "/// owns: [[x-widgets-shape]]", ")]", "pub struct Shape;");
    assert.deepEqual(tagsOf(source, "Shape"), []);
    assert.deepEqual(tagsOf(source, "Earlier"), []);
  });

  it("R17b: a blank line or plain comment between the doc and a multi-line attribute still detaches the doc", () => {
    for (const gap of ["", "// note"])
      assert.deepEqual(tagsOf(lines("/// owns: [[x-widgets-shape]]", gap, "#[derive(", "    Debug,", ")]", "pub struct Shape;"), "Shape"), [], JSON.stringify(gap));
  });

  const sig = (attribute: string) =>
    lines("/// owns: [[x-books-net-position]]", "/// verified: ledger-proof", ...(attribute === "" ? [] : attribute.split("\n")), "pub fn balance(a: i64, b: i64) -> i64 {", "    a - b", "}", "", "pub fn later() {}");

  it("R17b: the verified: hash does not change when a multi-line attribute is added, removed or edited", () => {
    const base = hashOf(sig("#[inline]"), "balance");
    assert.match(base ?? "", /^[0-9a-f]+$/);
    for (const attribute of ["#[cfg_attr(\n    feature = \"serde\",\n    derive(Debug),\n)]", "#[cfg_attr(\n    feature = \"other\",\n)]", "#[inline]\n#[allow(\n    clippy::all,\n)]", ""])
      assert.equal(hashOf(sig(attribute), "balance"), base, JSON.stringify(attribute));
  });

  it("R17b: the verified: hash still changes when the item changes, with a multi-line attribute above", () => {
    const attribute = "#[cfg_attr(\n    feature = \"serde\",\n)]";
    assert.notEqual(hashOf(sig(attribute).replace("a - b", "a + b"), "balance"), hashOf(sig(attribute), "balance"));
  });
});
