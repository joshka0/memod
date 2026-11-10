import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FILE, names, read, symbolOf, tagsOf } from "./kotlin-support.ts";

const HEADER = "/**\n * Cart screen state for the shop app.\n * module: [[shop-cart]]\n * premise: 55+1\n * owns: [[shop-cart-state]]\n */\n";

describe("K1-K5: file header", () => {
  it("K1: the first KDoc with module: before package is the header, after license comments and @file: annotations", () => {
    const r = read(`// Copyright 2026 Acme\n/* All rights reserved. */\n@file:JvmName("CartKt")\n\n${HEADER}package com.acme.shop\n\nimport kotlin.math.max\n\nfun total(a: Int, b: Int) = max(a, b)\n`);
    assert.equal(r.file.header?.module, "shop-cart");
    assert.deepEqual(r.file.header?.tags.filter((t) => t.kind === "premise"), [{ kind: "premise", ref: "55+1" }]);
    assert.equal(r.file.file, FILE);
    assert.deepEqual(r.problems, []);
  });

  it("K1: the first KDoc with module: after package and the import lines is the header", () => {
    const r = read(`package com.acme.shop\n\nimport kotlinx.coroutines.flow.Flow\nimport kotlin.math.max\n\n${HEADER}fun total(a: Int, b: Int) = max(a, b)\n`);
    assert.equal(r.file.header?.module, "shop-cart");
    assert.deepEqual(r.problems, []);
  });

  it("K1: a header comment directly above a declaration is not that declaration's doc comment", () => {
    const r = read(`package com.acme.shop\n${HEADER}fun total(a: Int, b: Int) = a + b\nfun count() = 1\n`);
    assert.equal(r.file.header?.module, "shop-cart");
    assert.deepEqual(r.symbols.map((s) => [s.symbol, s.tags]), [["total", []], ["count", []]]);
  });

  it("K1: a one-line header /** module: [[x]] */ counts", () => {
    assert.equal(read("/** module: [[shop-cart]] */\npackage com.acme.shop\n").file.header?.module, "shop-cart");
  });

  it("K2: a first KDoc without module: is no header but the doc comment of the declaration below", () => {
    const source = "package com.acme.shop\n\n/**\n * Adds one item.\n * owns: [[shop-cart-add]]\n */\nfun add(item: Item) {}\n";
    assert.equal(read(source).file.header, undefined);
    assert.deepEqual(tagsOf(source, "add"), [{ kind: "owns", topic: "shop-cart-add" }]);
    assert.equal(read("/** boundary: pure\n */\nfun add(item: Item) {}\n").file.header, undefined);
  });

  it("K2: a file with no KDoc has no header, and a plain /* */ comment with module: is no header", () => {
    assert.equal(read("package com.acme.shop\n\nfun add(item: Item) {}\n").file.header, undefined);
    assert.equal(read("/* module: [[shop-cart]] */\nfun add(item: Item) {}\n").file.header, undefined);
    assert.equal(read("// module: [[shop-cart]]\nfun add(item: Item) {}\n").file.header, undefined);
  });

  it("K3: boundary: pure sets the header pure; io and a missing boundary leave it not pure", () => {
    assert.equal(read("/**\n * module: [[shop-cart]]\n * boundary: pure\n */\n").file.header?.pure, true);
    assert.equal(read("/**\n * module: [[shop-cart]]\n * boundary: io\n */\n").file.header?.pure, false);
    assert.equal(read("/** module: [[shop-cart]] */\n").file.header?.pure, false);
  });

  it("K3: imports: lists the allowed imports in order", () => {
    const r = read("/**\n * module: [[shop-cart]]\n * boundary: pure\n * imports: kotlin.math.max, kotlinx.coroutines.flow.Flow\n */\npackage com.acme.shop\n");
    assert.deepEqual(r.file.header?.allowedImports, ["kotlin.math.max", "kotlinx.coroutines.flow.Flow"]);
    assert.deepEqual(read("/** module: [[shop-cart]] */\n").file.header?.allowedImports, []);
  });

  it("K4: a malformed header tag gives one malformed-tag finding at the file line of that tag line", () => {
    const r = read("// Copyright 2026 Acme\n\npackage com.acme.shop\n\n/**\n * module: [[shop-cart]]\n * Prose line.\n * boundary: maybe\n */\n\nfun add() {}\n");
    assert.deepEqual(r.problems.map((p) => [p.rule, p.file, p.line]), [["malformed-tag", FILE, 8]]);
  });

  it("K5: a KDoc with module: after the first declaration is not a header", () => {
    assert.equal(read("package com.acme.shop\n\nfun add() {}\n\n/**\n * module: [[shop-late]]\n * boundary: pure\n */\nfun remove() {}\n").file.header, undefined);
    assert.equal(read("/** Adds. */\nfun add() {}\n\n/** module: [[shop-late]] */\nfun remove() {}\n").file.header, undefined);
  });

  it("K5: a late KDoc does not change the real header", () => {
    const r = read("/** module: [[shop-cart]] */\npackage com.acme.shop\n\nfun add() {}\n\n/**\n * module: [[shop-late]]\n * boundary: pure\n * imports: evil.Thing\n */\nfun remove() {}\n");
    assert.equal(r.file.header?.module, "shop-cart");
    assert.equal(r.file.header?.pure, false);
    assert.deepEqual(r.file.header?.allowedImports, []);
  });
});

describe("K6-K9: which declarations give symbols", () => {
  it("K6: fun, val, var, const val, class, interface, object and typealias give one symbol each at the keyword line", () => {
    const decls = [
      "fun build(): Cart = Cart()",
      "val limit = 3",
      "var counter = 0",
      "const val MAX_ITEMS = 50",
      "class Store",
      "interface Sink { fun emit(e: Event) }",
      "object Registry",
      "typealias ItemId = String",
    ];
    const r = read(`package com.acme.shop\n\n${decls.join("\n")}\n`);
    assert.deepEqual(r.symbols.map((s) => [s.symbol, s.line]), ["build", "limit", "counter", "MAX_ITEMS", "Store", "Sink", "Registry", "ItemId"].map((n, i) => [n, i + 3]));
    assert.ok(r.symbols.every((s) => s.file === FILE && s.id === `${FILE}#${s.symbol}`));
  });

  const access: [string, string, boolean][] = [
    ["fun plain() {}", "plain", true],
    ["public fun api() {}", "api", true],
    ["internal fun inside() {}", "inside", true],
    ["internal suspend fun refresh() {}", "refresh", true],
    ["private fun hidden() {}", "hidden", false],
    ["private val secret = 1", "secret", false],
    ["private const val TAG = \"Cart\"", "TAG", false],
    ["private class Impl", "Impl", false],
    ["private object Cache", "Cache", false],
    ["private suspend fun load() {}", "load", false],
    ["@Composable private fun Row() {}", "Row", false],
    ["private inline fun <reified T> parse(s: String): T = TODO()", "parse", false],
    ["private typealias Raw = Map<String, Any>", "Raw", false],
  ];
  for (const [line, name, exported] of access)
    it(`K7: ${line} is ${exported ? "exported" : "not exported"}`, () => {
      const s = symbolOf(`val before = 1\n${line}\n`, name);
      assert.ok(s !== undefined, `symbols: ${names(line)}`);
      assert.equal(s.exported, exported);
      assert.equal(s.line, 2);
    });

  const modified: [string, string][] = [
    ["data class User(val id: String, val name: String)", "User"],
    ["enum class Mode { Light, Dark }", "Mode"],
    ["sealed class Result", "Result"],
    ["sealed interface UiEvent", "UiEvent"],
    ["value class UserId(val raw: String)", "UserId"],
    ["annotation class Tracked", "Tracked"],
    ["abstract class Base", "Base"],
    ["open class Plain", "Plain"],
    ["fun interface Clock { fun now(): Long }", "Clock"],
    ["suspend fun load() {}", "load"],
    ["inline fun <reified T> parse(s: String): T = TODO()", "parse"],
    ["lateinit var session: Session", "session"],
    ["@Composable fun Screen() {}", "Screen"],
    ["@JvmInline value class Cents(val v: Long)", "Cents"],
    ["expect fun platform(): String", "platform"],
    ["actual fun platform(): String = \"android\"", "platform"],
    ["@Preview @Composable fun CartPreview() {}", "CartPreview"],
    ["@Suppress(\"UNCHECKED_CAST\") fun cast(x: Any) = x as String", "cast"],
    ["public suspend inline fun <T> retry(block: () -> T): T = block()", "retry"],
  ];
  for (const [line, name] of modified)
    it(`K8: modifiers and inline annotations keep the declaration (${line})`, () => {
      const s = symbolOf(`val before = 1\n${line}\n`, name);
      assert.ok(s !== undefined, `symbols: ${names(line)}`);
      assert.equal(s.line, 2);
      assert.equal(s.exported, true);
    });

  it("K9: interface, fun interface, typealias and data, enum, sealed, value and annotation classes carry typeOnly; the other kinds do not", () => {
    const source = [
      "class A", "open class B", "abstract class C", "object D", "fun e() {}", "val f = 1", "var g = 2", "const val H = 3", "suspend fun i() {}",
      "interface J", "fun interface K { fun run() }", "typealias L = Int", "data class M(val x: Int)", "enum class N { A }",
      "sealed class O", "sealed interface P", "value class Q(val v: Int)", "annotation class R", "@JvmInline value class S(val v: Int)",
    ].join("\n");
    const flags = Object.fromEntries(read(source).symbols.map((s) => [s.symbol, s.typeOnly === true]));
    assert.deepEqual(flags, {
      A: false, B: false, C: false, D: false, e: false, f: false, g: false, H: false, i: false,
      J: true, K: true, L: true, M: true, N: true, O: true, P: true, Q: true, R: true, S: true,
    });
  });
});
