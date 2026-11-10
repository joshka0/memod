import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extractKotlinRecords } from "../src/extract-kotlin.pure.ts";
import { FILE, hashOf, names, read, swap } from "./kotlin-support.ts";

describe("K10-K13: top level only", () => {
  it("K10: nothing in a class body, object, companion object, function body or lambda gives a symbol, also with wrong indentation", () => {
    const source = [
      "package com.acme.shop",
      "",
      "class CartViewModel(private val repo: CartRepo) : ViewModel() {",
      "fun add(item: Item) {",
      "val local = 1",
      "}",
      "val state = MutableStateFlow(0)",
      "class Inner",
      "companion object {",
      "fun create() = CartViewModel(CartRepo())",
      "const val KEY = \"cart\"",
      "}",
      "}",
      "object Analytics {",
      "fun track(e: String) {}",
      "val enabled = true",
      "}",
      "fun run() {",
      "val x = 1",
      "fun localFn() {}",
      "repo.items.forEach { item ->",
      "val y = item",
      "fun inLambda() {}",
      "}",
      "}",
      "val handler: () -> Unit = {",
      "val inside = 1",
      "fun deep() {}",
      "}",
      "class After",
      "",
    ].join("\n");
    assert.deepEqual(names(source), ["CartViewModel", "Analytics", "run", "handler", "After"]);
    assert.equal(read(source).symbols.find((s) => s.symbol === "After")!.line, 30);
  });

  it("K10: a one-line body with a nested val gives only the function", () => {
    assert.deepEqual(names("fun f() { val x = 1 }\nfun g() {}\n"), ["f", "g"]);
  });

  it("K10: an indented member of a class and a Compose lambda give no symbol", () => {
    const source = "@Composable\nfun CartScreen(items: List<Item>) {\n    Column {\n        items.forEach { item ->\n            val price = item.price\n            fun fmt() = price\n        }\n    }\n}\nfun after() {}\n";
    assert.deepEqual(names(source), ["CartScreen", "after"]);
  });

  const extensions: [string, string, boolean][] = [
    ["fun String.slug(): String = lowercase()", "String.slug", true],
    ["fun <T> List<T>.second(): T = this[1]", "List.second", true],
    ["val Context.dataStore by preferencesDataStore(name = \"settings\")", "Context.dataStore", true],
    ["fun String?.orDash(): String = this ?: \"-\"", "String.orDash", true],
    ["fun <T> first(xs: List<T>): T = xs.first()", "first", true],
    ["suspend fun CartRepo.reload() {}", "CartRepo.reload", true],
    ["inline fun <reified T> Intent.extra(key: String): T? = null", "Intent.extra", true],
    ["fun Map<String, Int>.total(): Int = values.sum()", "Map.total", true],
    ["private fun String.hidden(): String = this", "String.hidden", false],
  ];
  for (const [line, name, exported] of extensions)
    it(`K11: ${line} is ${name}`, () => {
      const r = read(`val before = 1\n${line}\n`);
      assert.deepEqual(r.symbols.map((s) => s.symbol), ["before", name]);
      assert.equal(r.symbols[1]!.exported, exported);
      assert.equal(r.symbols[1]!.line, 2);
    });

  it("K12: package, import, init, a destructuring val and a @file: line give no symbol", () => {
    const source = ["@file:JvmName(\"CartKt\")", "package com.acme.shop", "import kotlin.math.max", "init {", "}", "val (a, b) = pair()", "fun real() {}", ""].join("\n");
    assert.deepEqual(names(source), ["real"]);
  });

  it("K12: a name in backticks gives the symbol without them", () => {
    const r = read("fun `is ready`(): Boolean = true\nval `class` = 1\nclass `Checkout Flow`\nfun `adds item to cart`() {}\n");
    assert.deepEqual(r.symbols.map((s) => [s.symbol, s.id]), [
      ["is ready", `${FILE}#is ready`],
      ["class", `${FILE}#class`],
      ["Checkout Flow", `${FILE}#Checkout Flow`],
      ["adds item to cart", `${FILE}#adds item to cart`],
    ]);
  });

  it("K12b: overloads of one name give one symbol, at the first one", () => {
    const r = read("package com.acme.shop\n\nfun show(a: Int) {}\nfun other() {}\nfun show(a: String) {}\nfun show(a: Boolean) {}\n");
    assert.deepEqual(r.symbols.map((s) => [s.symbol, s.line]), [["show", 3], ["other", 4]]);
  });

  it("K12b: a val or fun in a multi-line constructor or parameter list gives no symbol", () => {
    const source = [
      "data class CartItem(",
      "    val id: String,",
      "    var qty: Int,",
      "    private val note: String? = null,",
      ")",
      "class Cart(",
      "val total: Int,",
      "val onChange: (Int) -> Unit,",
      ") {",
      "}",
      "fun render(",
      "    items: List<Item>,",
      "    val onClick: () -> Unit,",
      ") {}",
      "fun after() {}",
      "",
    ].join("\n");
    assert.deepEqual(names(source), ["CartItem", "Cart", "render", "after"]);
  });

  it("K12b: known limit: the hash of a verified overload covers only the first one", () => {
    const doc = "/**\n * owns: [[shop-display]]\n * verified: show-proof\n */\n";
    const base = `${doc}fun show(a: Int) { println(a) }\nfun show(a: String) { println(a) }\n`;
    const hash = hashOf(base, "show");
    assert.match(hash!, /^[0-9a-f]+$/);
    assert.equal(hashOf(swap(base, "show(a: String) { println(a) }", "show(a: String) { println(a + a) }"), "show"), hash, "the second overload is outside the hash");
    assert.notEqual(hashOf(swap(base, "show(a: Int) { println(a) }", "show(a: Int) { println(a + 1) }"), "show"), hash, "the first overload is inside the hash");
  });

  it("K13: braces and declaration words in strings, raw strings, templates, char literals, line comments and nested block comments open nothing and give no symbol", () => {
    const source = [
      'val a = "{"',
      'val b = """',
      "  { {",
      "  fun fake() {}",
      '"""',
      'val c = "${f("}")}"',
      'val d = """${f("}")} {',
      "  class Fake {",
      '"""',
      "val e = '{'",
      "val g = '\\''",
      "val h = '}'",
      'val i = "fun inner() { val nope = 1 }"',
      "val j = 1 // {",
      "/* outer /* inner { */ still { */",
      'val k = "\\"{"',
      "/*",
      "fun fake3() {}",
      "*/",
      "// class Commented {",
      'val l = "$name {"',
      "fun after() {}",
      "",
    ].join("\n");
    assert.deepEqual(names(source), ["a", "b", "c", "d", "e", "g", "h", "i", "j", "k", "l", "after"]);
    assert.equal(read(source).symbols.at(-1)!.line, 22);
  });

  it("K13: closing braces in strings, raw strings, templates, char literals, line comments and nested block comments do not end a scope", () => {
    const source = [
      "fun f() {",
      '    val s = "}"',
      '    val m = """',
      "        }}",
      '    """',
      '    val t = "${g("}")}"',
      '    val u = """${g("}")} }"""',
      "    val c = '}'",
      "    val q = '\\''",
      "    // } }",
      "    /* } /* } */ } */",
      "    val inner = 1",
      "}",
      "fun after() {}",
      "",
    ].join("\n");
    assert.deepEqual(names(source), ["f", "after"]);
    assert.equal(read(source).symbols.at(-1)!.line, 14);
  });

  it("K13: a Compose function with a string template holding braces does not hide the next declaration", () => {
    const source = 'import androidx.compose.material3.Text\n\n@Composable\nfun Greeting(name: String) {\n    Text(text = "Hello, ${name.ifEmpty { "{anonymous}" }}!")\n}\n\nfun after() {}\n';
    assert.deepEqual(names(source), ["Greeting", "after"]);
    assert.equal(extractKotlinRecords(FILE, source).symbols.at(-1)!.line, 8);
  });
});
