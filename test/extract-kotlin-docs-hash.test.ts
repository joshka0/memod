import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FILE, hashOf, read, swap, symbolOf, tagsOf } from "./kotlin-support.ts";

const OWNS = [{ kind: "owns", topic: "shop-cart-add" }];

describe("K14-K18: doc comments", () => {
  it("K14: a one-line KDoc directly before a declaration gives its tags and does not leak to the next one", () => {
    const source = "/** owns: [[shop-cart-add]] */\nfun add(item: Item) {}\n/** owns: [[shop-cart-limit]] */\nconst val LIMIT = 3\nval other = 4\n";
    assert.deepEqual(tagsOf(source, "add"), OWNS);
    assert.deepEqual(tagsOf(source, "LIMIT"), [{ kind: "owns", topic: "shop-cart-limit" }]);
    assert.deepEqual(tagsOf(source, "other"), []);
  });

  it("K14: a multi-line KDoc with a leading * on each line gives its tags in source order, prose and @param lines ignored", () => {
    const source = "package com.acme.shop\n\nval before = 1\n\n/**\n * Adds one item.\n *\n * @param item the item to add\n * owns: [[shop-cart-add]]\n * post: returns the new count.\n */\nfun add(item: Item): Int = 1\n";
    assert.deepEqual(tagsOf(source, "add"), [...OWNS, { kind: "post", text: "returns the new count." }]);
    assert.deepEqual(read(source).problems, []);
  });

  it("K14: a multi-line KDoc with no leading * gives its tags", () => {
    const source = "val before = 1\n\n/**\nAdds one item.\nowns: [[shop-cart-add]]\npost: returns the new count.\n*/\nfun add(item: Item): Int = 1\n";
    assert.deepEqual(tagsOf(source, "add"), [...OWNS, { kind: "post", text: "returns the new count." }]);
  });

  it("K14: a KDoc before a class gives the class its tags", () => {
    assert.deepEqual(tagsOf("val before = 1\n/**\n * owns: [[shop-cart-add]]\n */\ndata class CartLine(val id: String)\n", "CartLine"), OWNS);
  });

  it("K15: annotation lines between the KDoc and the declaration keep the tags, and the symbol line is the keyword line", () => {
    const source = "val before = 1\n\n/** owns: [[shop-cart-add]] */\n@Composable\n@OptIn(ExperimentalMaterial3Api::class)\nfun CartScreen() {}\n";
    const s = symbolOf(source, "CartScreen")!;
    assert.deepEqual(s.tags, OWNS);
    assert.equal(s.line, 6);
  });

  it("K15: an annotation over several lines keeps the tags, and the symbol line is the keyword line", () => {
    const source = "val before = 1\n\n/**\n * owns: [[shop-cart-add]]\n */\n@Preview(\n    name = \"Cart\",\n    showBackground = true,\n)\n@Composable\nfun CartPreview() {}\n";
    const s = symbolOf(source, "CartPreview")!;
    assert.deepEqual(s.tags, OWNS);
    assert.equal(s.line, 11);
  });

  it("K15: a malformed tag above annotation lines is reported at its own file line", () => {
    const r = read("val before = 1\n/**\n * Adds.\n * boundary: maybe\n */\n@Composable\n@Stable\nfun add() {}\n");
    assert.deepEqual(r.problems.map((p) => [p.rule, p.line]), [["malformed-tag", 4]]);
  });

  const detached: [string, string][] = [
    ["a blank line", "/** owns: [[shop-cart-add]] */\n\nfun add() {}\n"],
    ["a // comment", "/** owns: [[shop-cart-add]] */\n// note\nfun add() {}\n"],
    ["a blank line between the KDoc and an annotation", "/** owns: [[shop-cart-add]] */\n\n@Composable\nfun add() {}\n"],
    ["a blank line between an annotation and the declaration", "/** owns: [[shop-cart-add]] */\n@Composable\n\nfun add() {}\n"],
    ["a // comment between an annotation and the declaration", "/** owns: [[shop-cart-add]] */\n@Composable\n// note\nfun add() {}\n"],
    ["a // comment between the KDoc and an annotation", "/**\n * owns: [[shop-cart-add]]\n */\n// note\n@Composable\nfun add() {}\n"],
  ];
  for (const [name, source] of detached)
    it(`K16: ${name} between them detaches the tags`, () => {
      assert.deepEqual(tagsOf(`val before = 1\n${source}`, "add"), []);
    });

  it("K17: a malformed tag gives one malformed-tag finding at its file line", () => {
    const r = read("val before = 1\n\n/**\n * Adds one.\n * owns: [[shop-cart-add]]\n * boundary: maybe\n */\nfun add() {}\n");
    assert.deepEqual(r.problems.map((p) => [p.rule, p.file, p.line]), [["malformed-tag", FILE, 6]]);
    assert.deepEqual(read("val before = 1\n/** owns: not-a-topic */\nfun add() {}\n").problems.map((p) => [p.rule, p.line]), [["malformed-tag", 2]]);
  });

  it("K17: prose lines and unknown keys are ignored, with no finding", () => {
    const source = "val before = 1\n/**\n * Adds an item. Note: this is prose.\n * See also: the manual\n * @return the count\n * owns: [[shop-cart-add]]\n */\nfun add(): Int = 1\n";
    assert.deepEqual(read(source).problems, []);
    assert.deepEqual(tagsOf(source, "add"), OWNS);
  });

  it("K18: a plain /* */ comment and // lines give no tags and no finding", () => {
    const plain = read("val before = 1\n/* owns: [[shop-cart-add]]\n   boundary: maybe */\nfun add() {}\n");
    assert.deepEqual([plain.symbols[1]!.tags, plain.problems], [[], []]);
    const lines = read("val before = 1\n// owns: [[shop-cart-add]]\n// boundary: maybe\n/// owns: [[shop-cart-add]]\nfun add() {}\n");
    assert.deepEqual([lines.symbols[1]!.tags, lines.problems], [[], []]);
  });

  it("K18: // lines add nothing to a real KDoc above them", () => {
    assert.deepEqual(tagsOf("val before = 1\n// owns: [[shop-cart-fake]]\n/** owns: [[shop-cart-add]] */\nfun add() {}\n", "add"), OWNS);
  });
});

/** A KDoc with an owns and a verified tag, `extraDoc` inside it, and `above` (annotation lines) between it and `decl`. */
const tagged = (decl: string, above = "", extraDoc = "") => `/**\n * owns: [[shop-cart-total]]\n${extraDoc} * verified: ledger-proof\n */\n${above}${decl}\n`;
const FUNC = "fun balance(deposits: List<Int>, fees: List<Int>): Int {\n    val gross = deposits.sum()\n    return gross - fees.sum() + 1\n}";
const OTHER = "fun audit(): Int = 1\n";

describe("K19-K23: code hash", () => {
  it("K19: a declaration with a verified: tag carries a codeHash and the tag; others carry none", () => {
    const source = `${tagged(FUNC)}\n/** owns: [[shop-cart-audit]] */\n${OTHER}\nval bare = 1\n`;
    assert.match(hashOf(source, "balance")!, /^[0-9a-f]{8,}$/);
    assert.deepEqual(tagsOf(source, "balance"), [{ kind: "owns", topic: "shop-cart-total" }, { kind: "verified", check: "ledger-proof" }]);
    assert.equal("codeHash" in symbolOf(source, "audit")!, false);
    assert.equal("codeHash" in symbolOf(source, "bare")!, false);
  });

  it("K19: two different declarations give two hashes", () => {
    assert.notEqual(hashOf(tagged("val a = 1"), "a"), hashOf(tagged("val b = 2"), "b"));
  });

  const unchanged: [string, string][] = [
    ["a doc line is added", tagged(FUNC, "", " * post: returns cents\n")],
    ["the owns topic is reworded", tagged(FUNC).replace("shop-cart-total", "shop-ledger-total")],
    ["an annotation line is added above the declaration", tagged(FUNC, "@Suppress(\"unused\")\n")],
    ["another declaration is added above", `${OTHER}\n${tagged(FUNC)}`],
    ["another declaration below it changes", `${tagged(FUNC)}\n${swap(OTHER, "= 1", "= 2")}`],
  ];
  const base = hashOf(`${tagged(FUNC)}\n${OTHER}`, "balance");
  for (const [name, source] of unchanged)
    it(`K20: the hash stays the same when ${name}`, () => {
      assert.equal(hashOf(source, "balance"), base);
    });

  it("K20: the hash stays the same when an existing annotation line above changes", () => {
    const a = `${tagged(FUNC, "@Stable\n")}`;
    assert.equal(hashOf(a.replace("@Stable", "@Immutable"), "balance"), hashOf(a, "balance"));
  });

  const changed: [string, string][] = [
    ["in the signature", swap(FUNC, "fees: List<Int>", "fee: List<Int>")],
    ["in the body", swap(FUNC, "val gross", "val gros")],
    ["on the last line of the body", swap(FUNC, "gross - fees", "gross + fees")],
    ["on the last character of the last body line", swap(FUNC, "+ 1\n}", "+ 2\n}")],
  ];
  for (const [name, decl] of changed)
    it(`K21: the hash changes when one character changes ${name}`, () => {
      assert.notEqual(hashOf(tagged(decl), "balance"), hashOf(tagged(FUNC), "balance"));
    });

  /** [name, symbol, declaration, a change inside it, a change after it]. */
  const covered: [string, string, string, [string, string]][] = [
    ["a function with a multi-line parameter list", "configure", "fun configure(\n    name: String,\n    retries: Int,\n): Int {\n    return retries\n}", ["retries: Int,\n", "retries: Long,\n"]],
    ["a one-line val", "limit", "val limit = 10", ["10", "11"]],
    ["an expression body on the same line", "inc", "fun inc(x: Int) = x + 1", ["x + 1", "x + 2"]],
    ["an expression body that opens a block, change on the last line", "load", "fun load() = run {\n    val a = 1\n    a + 1\n}", ["a + 1", "a + 2"]],
    ["an expression body that opens a block, change on the first line", "load", "fun load() = run {\n    val a = 1\n    a + 1\n}", ["run {", "runCatching {"]],
    ["a val by lazy block", "client", "val client by lazy {\n    Client(\n        host = \"example.com\",\n    )\n}", ["example.com", "example.org"]],
    ["a class with a constructor and a body, change in the constructor", "Cart", "class Cart(\n    val id: String,\n    val items: List<Item>,\n) {\n    fun count() = items.size\n}", ["val id: String", "val id: Long"]],
    ["a class with a constructor and a body, change in its last member", "Cart", "class Cart(\n    val id: String,\n    val items: List<Item>,\n) {\n    fun count() = items.size\n}", ["items.size", "items.size + 1"]],
    ["a val whose value is a multi-line call", "ports", "val ports = listOf(\n    80,\n    443,\n)", ["443", "444"]],
    ["a val with a multi-line call on the last line", "client", "val client = Client(\n    host = \"example.com\",\n    port = 443)", ["443)", "444)"]],
  ];
  for (const [name, symbol, decl, [from, to]] of covered)
    it(`K22: the hash covers ${name}`, () => {
      const after = "fun z() {}";
      const hash = hashOf(`${tagged(decl)}${after}\n`, symbol);
      assert.match(hash!, /^[0-9a-f]{8,}$/);
      assert.notEqual(hashOf(`${tagged(swap(decl, from, to))}${after}\n`, symbol), hash, "a change inside the declaration");
      assert.equal(hashOf(`${tagged(decl)}${swap(after, "{}", "{ 1 }")}\n`, symbol), hash, "a change after the declaration");
    });

  it("K23: known limit: a value that continues on the next line with no open bracket is hashed only to the end of its first line", () => {
    const cases: [string, string, string][] = [
      ["f", "fun f() =", "fun f(x: Int) ="],
      ["total", "val total =", "val total: Int ="],
    ];
    for (const [symbol, first, changedFirst] of cases) {
      const hash = (head: string, rest: string) => hashOf(`${tagged(`${head}\n    ${rest}`)}fun z() {}\n`, symbol);
      const base = hash(first, "b + c");
      assert.match(base!, /^[0-9a-f]{8,}$/);
      assert.equal(hash(first, "b + d"), base, `${first}: the continuation line is outside the hash`);
      assert.notEqual(hash(changedFirst, "b + c"), base, `${first}: the first line is inside the hash`);
    }
  });
});
