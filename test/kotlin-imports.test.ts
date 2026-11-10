import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { importLinked, kotlinImportTargets } from "../src/imports.pure.ts";
import { importsOf, indexOf, kt, lintFiles, modulesOf } from "./kotlin-lint-support.ts";

describe("K24: each import line is one import with its full name", () => {
  it("K24: a name, a star import and an aliased import give their specifier at their line; text in strings and comments gives none", () => {
    const source = kt(
      "package com.example.shop",
      "",
      "import android.content.Context",
      "import com.example.core.*",
      "import com.example.net.ApiClient as Api",
      "import kotlinx.coroutines.flow.Flow // for load()",
      "",
      "// import com.example.fake.Commented",
      "/* import com.example.fake.Block */",
      "class ShopLoader(private val context: Context) {",
      '    val hint = "import com.example.fake.InString"',
      '    val sql = """',
      "import com.example.fake.InRaw",
      '    """.trimIndent()',
      "    fun load(api: Api): Flow<Int> = TODO()",
      "}",
    );
    assert.deepEqual(importsOf(source), [
      ["android.content.Context", 3],
      ["com.example.core.*", 4],
      ["com.example.net.ApiClient", 5],
      ["kotlinx.coroutines.flow.Flow", 6],
    ]);
  });
});

describe("K25: the record lists what the file declares for other files", () => {
  it("K25: each public top-level declaration is <package>.<name>, an extension is its bare name, and a private or nested one is absent", () => {
    const source = kt(
      "package com.example.ui",
      "",
      "import android.content.Context",
      "",
      "@Composable",
      "fun UserCard(user: User) {}",
      'internal fun formatPrice(cents: Int) = "$cents"',
      "public class UiState(val loading: Boolean)",
      "private fun hidden() = Unit",
      "private class Cache",
      "private val secret = 1",
      "object Theme {",
      "    fun accent() = 1",
      "}",
      "interface Clickable",
      "typealias UserId = String",
      "data class User(val id: UserId)",
      "fun String.slug() = lowercase().replace(' ', '-')",
      'val Context.dataStore by preferencesDataStore(name = "settings")',
      "const val DEFAULT_PADDING = 16",
    );
    const expected = ["Clickable", "DEFAULT_PADDING", "Theme", "UiState", "User", "UserCard", "UserId", "dataStore", "formatPrice", "slug"];
    assert.deepEqual(modulesOf(source), expected.map((n) => `com.example.ui.${n}`).sort());
  });

  it("K25: a file with no package lists bare names", () => {
    assert.deepEqual(modulesOf(kt("class Parser", "private fun skip() = Unit", "fun String.slug() = this")), ["Parser", "slug"]);
  });
});

const UI = "com.example.ui";
describe("K26: .kt files are import-linked by name, whatever the path", () => {
  const index = indexOf({
    "app/src/main/kotlin/widgets/UserCard.kt": kt(`package ${UI}`, "", "fun UserCard(user: String) {}"),
    "app/src/main/kotlin/res/Colors.kt": kt("package com.example.theme", "", "object Colors { val Primary = 0xFF6200EE }"),
    "app/src/main/kotlin/res/dark/Dark.kt": kt("package com.example.theme.dark", "", "val DarkSurface = 1"),
    "app/src/main/kotlin/vendor/Card.kt": kt("package com.other", "", "fun UserCard() {}"),
    "app/src/main/kotlin/home/HomeScreen.kt": kt("package com.example.home", "", `import ${UI}.UserCard as Card`, "", "fun home() = 1"),
    "app/src/main/kotlin/home/Palette.kt": kt("package com.example.palette", "", "import com.example.theme.Colors.Primary", "", "val tint = 1"),
    "app/src/main/kotlin/home/Chrome.kt": kt("package com.example.chrome", "", "import com.example.theme.*", "", "val frame = 1"),
    "app/src/main/kotlin/home/Stray.kt": kt("package com.example.stray", "", `import ${UI}.UserCardList`, "import com.example.ghost.Missing", "", "val lone = 1"),
    "app/src/main/kotlin/home/Vendor.kt": kt("package com.example.vendor", "", "import com.other.UserCard", "", "val shop = 1"),
  });
  const P = "app/src/main/kotlin/";
  const linked = (a: string, b: string) => [importLinked(index, `${P}${a}`, `${P}${b}`), importLinked(index, `${P}${b}`, `${P}${a}`)];

  it("K26: an import of a declared name links both files, from either side; an alias does not matter", () => {
    assert.deepEqual(linked("home/HomeScreen.kt", "widgets/UserCard.kt"), [true, true]);
    assert.deepEqual(kotlinImportTargets(index, `${P}home/HomeScreen.kt`, `${UI}.UserCard`), [`${P}widgets/UserCard.kt`]);
  });

  it("K26: an import of a member of a declared name links to the file that declares it", () => {
    assert.deepEqual(linked("home/Palette.kt", "res/Colors.kt"), [true, true]);
    assert.deepEqual(kotlinImportTargets(index, `${P}home/Palette.kt`, "com.example.theme.Colors.Primary"), [`${P}res/Colors.kt`]);
  });

  it("K26: a star import links the files that declare in that package, and not those of a sub-package", () => {
    assert.deepEqual(linked("home/Chrome.kt", "res/Colors.kt"), [true, true]);
    assert.deepEqual(linked("home/Chrome.kt", "res/dark/Dark.kt"), [false, false]);
    assert.deepEqual(kotlinImportTargets(index, `${P}home/Chrome.kt`, "com.example.theme.*"), [`${P}res/Colors.kt`]);
  });

  it("K26: an import of another package, of a longer name, or of a name no file declares links nothing", () => {
    for (const other of ["widgets/UserCard.kt", "res/Colors.kt", "res/dark/Dark.kt", "vendor/Card.kt", "home/HomeScreen.kt"])
      assert.deepEqual(linked("home/Stray.kt", other), [false, false], other);
    assert.deepEqual(linked("home/Vendor.kt", "vendor/Card.kt"), [true, true]);
    assert.deepEqual(linked("home/Vendor.kt", "widgets/UserCard.kt"), [false, false]);
  });
});

describe("K27: two .kt files of one package are linked by a use of a name, with no import", () => {
  const P = "app/src/main/kotlin/ui/";
  const files: Record<string, string> = {
    "UserCard.kt": kt(`package ${UI}`, "", "@Composable", "fun UserCard(user: String) {}"),
    "UiState.kt": kt(`package ${UI}`, "", "sealed interface UiState {", "    object Loading : UiState", "}"),
    "Prices.kt": kt(`package ${UI}`, "", 'fun formatPrice(cents: Int): String = "%.2f".format(cents / 100.0)'),
    "Slug.kt": kt(`package ${UI}`, "", "fun String.slug(): String = lowercase().replace(' ', '-')"),
    "ProfileScreen.kt": kt(`package ${UI}`, "", "@Composable", "fun ProfileScreen(name: String) {", "    UserCard(name)", "}"),
    "HomeViewModel.kt": kt(`package ${UI}`, "", "class HomeViewModel {", "    val s: UiState = UiState.Loading", "}"),
    "Cart.kt": kt(`package ${UI}`, "", 'fun cartLabel(total: Int) = "Total " + formatPrice(total)'),
    "Post.kt": kt(`package ${UI}`, "", 'fun postPath() = "/posts/" + "Hello World".slug()'),
    "Docs.kt": kt(
      `package ${UI}`,
      "",
      "// Renders UserCard(user) and calls formatPrice(2) on a UiState",
      '/* "a".slug() */',
      'const val NOTE = "see UserCard(user), formatPrice(2), \\"a\\".slug(), val s: UiState"',
      'val RAW = """',
      "  UserCard(x)",
      "  formatPrice(3)",
      '""".trimIndent()',
    ),
    "Idle.kt": kt(`package ${UI}`, "", "fun idleTicks() = 0"),
    "Elsewhere.kt": kt("package com.example.other", "", 'fun elsewhere() = UserCard("x") + formatPrice(1)'),
  };
  const index = indexOf(Object.fromEntries(Object.entries(files).map(([n, t]) => [`${P}${n}`, t])));
  const names = Object.keys(files);

  it("K27: a capitalised name or a call links the files, an extension call too; a use in a string or comment, an unrelated file and another package do not", () => {
    const expected = ["Cart.kt|Prices.kt", "HomeViewModel.kt|UiState.kt", "Post.kt|Slug.kt", "ProfileScreen.kt|UserCard.kt"];
    const linked: string[] = [];
    for (const a of names)
      for (const b of names) if (a < b && importLinked(index, `${P}${a}`, `${P}${b}`)) linked.push(`${a}|${b}`);
    assert.deepEqual(linked.sort(), expected);
  });
});

describe("K28: a private declaration links nothing", () => {
  const P = "app/src/main/kotlin/util/";
  const index = indexOf({
    [`${P}Internals.kt`]: kt("package com.example.util", "", "private fun render() = Unit", "private class Cache", "private val limit = 3", "", "fun exported() = limit"),
    [`${P}Control.kt`]: kt("package com.example.util", "", "fun control() = exported()"),
    [`${P}Caller.kt`]: kt("package com.example.util", "", "fun caller() { render(); Cache() }"),
    [`${P}Importer.kt`]: kt("package com.example.app", "", "import com.example.util.render", "import com.example.util.Cache", "", "val x = 1"),
  });

  it("K28: a private name is not in modules, and a use or an import of it does not link; the public name next to it does", () => {
    assert.deepEqual(index.files.find((f) => f.file === `${P}Internals.kt`)!.modules, ["com.example.util.exported"]);
    assert.equal(importLinked(index, `${P}Control.kt`, `${P}Internals.kt`), true);
    assert.equal(importLinked(index, `${P}Caller.kt`, `${P}Internals.kt`), false);
    assert.equal(importLinked(index, `${P}Importer.kt`, `${P}Internals.kt`), false);
  });
});

describe("K29: a .kt file and a .ts, .ex or .swift file are never linked by a name", () => {
  const index = indexOf({
    "core/Parser.kt": kt("class Parser"),
    "core/Codec.kt": kt("package com.example", "", "class Codec"),
    "core/Checkout.kt": kt("fun checkout() = formatPrice(5)"),
    "lib/runner.ex": "defmodule Runner do\n  def go(x), do: Parser.parse(x)\nend\n",
    "src/runner.ts": 'import { Parser } from "Parser";\nimport { Codec } from "com.example.Codec";\nexport const p = [Parser, Codec];\n',
    "src/prices.ts": "export function formatPrice(cents: number) { return cents; }\n",
    "Sources/Runner.swift": "import Parser\nfunc formatPrice(_ cents: Int) -> Int { cents }\n",
  });
  for (const other of ["lib/runner.ex", "src/runner.ts", "src/prices.ts", "Sources/Runner.swift"])
    it(`K29: ${other} is not linked to a .kt file that declares the same name`, () => {
      for (const kotlin of ["core/Parser.kt", "core/Codec.kt", "core/Checkout.kt"]) {
        assert.equal(importLinked(index, kotlin, other), false, `${kotlin} -> ${other}`);
        assert.equal(importLinked(index, other, kotlin), false, `${other} -> ${kotlin}`);
      }
    });
});

describe("K30: a pure .kt file may import only the names its header lists", () => {
  const rules = (imports: string, boundary = "pure") =>
    kt(
      "/**",
      " * module: [[x-pricing-rules]]",
      ` * boundary: ${boundary}`,
      ` * imports: ${imports}`,
      " */",
      "package com.example.pricing",
      "",
      "import kotlin.math.max",
      "import kotlin.math.min",
      "import java.io.File",
      "import com.example.money.Money as Cash",
      "",
      "/**",
      " * owns: [[x-pricing-rules-total]]",
      " */",
      "fun total(items: List<Int>): Int = max(0, items.sum() - min(1, items.size)) + Tax.rate()",
    );
  const TAX = kt("package com.example.pricing", "", "object Tax {", "    fun rate() = 2", "}");
  const violations = (source: string) =>
    lintFiles({ "app/src/main/kotlin/pricing/Rules.kt": source, "app/src/main/kotlin/pricing/Tax.kt": TAX }).filter((f) => f.rule === "boundary-violation");

  it("K30: each import the header does not list gives boundary-violation at its line; a same-package use gives none", () => {
    const found = violations(rules("kotlin.math.max"));
    assert.deepEqual(found.map((f) => f.line), [9, 10, 11]);
    assert.deepEqual(found.map((f) => f.file), Array(3).fill("app/src/main/kotlin/pricing/Rules.kt"));
    assert.ok(found[0]!.message.includes("kotlin.math.min"), found[0]!.message);
    assert.ok(found[1]!.message.includes("java.io.File"), found[1]!.message);
    assert.ok(found[2]!.message.includes("com.example.money.Money"), found[2]!.message);
  });

  it("K30: none when the header lists every import, or when the file is not pure; all of them when it lists none", () => {
    assert.deepEqual(violations(rules("kotlin.math.max, kotlin.math.min, java.io.File, com.example.money.Money")), []);
    assert.deepEqual(violations(rules("none", "io")), []);
    assert.deepEqual(violations(rules("none")).map((f) => f.line), [8, 9, 10, 11]);
  });
});

describe("K31: known limit, a same-package use of a lowercase property with no call", () => {
  it("K31: val a = defaultPadding does not link the two files", () => {
    const index = indexOf({
      "app/src/main/kotlin/ui/Dimens.kt": kt("package com.example.ui", "", "val defaultPadding = 16"),
      "app/src/main/kotlin/ui/Box.kt": kt("package com.example.ui", "", "val a = defaultPadding"),
    });
    assert.equal(importLinked(index, "app/src/main/kotlin/ui/Box.kt", "app/src/main/kotlin/ui/Dimens.kt"), false);
    assert.equal(importLinked(index, "app/src/main/kotlin/ui/Dimens.kt", "app/src/main/kotlin/ui/Box.kt"), false);
  });
});
