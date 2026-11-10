import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { extractRustRecords } from "../src/extract-rust.pure.ts";
import { extractSwiftRecords } from "../src/extract-swift.pure.ts";
import { BROKEN, kt, lintFiles, owner, read } from "./kotlin-lint-support.ts";
import { findings, makeRepo, memod, write } from "./support.ts";

const K = "app/src/main/kotlin/com/example/";
/** An untagged public function at line 3. */
const helper = (pkg: string) => kt(`package ${pkg}`, "", "fun helper() = 1");

describe("K32, K35, K36: memod lint on a repo with .kt files", () => {
  const repo = makeRepo({
    [`${K}Tracked.kt`]: BROKEN.replace("renderBroken", "tracked"),
    "settings.gradle.kts": 'rootProject.name = "shop"\n',
  });
  // Written after the commit, so these files are untracked and count as changed.
  write(repo.dir, {
    [`${K}deep/Deep.kt`]: kt("package com.example.deep", "", "/**", " * Renders the deep view.", " * boundary: maybe", " */", "fun renderDeep() = Unit"),
    "app/build.gradle.kts": kt("/**", " * owns: nope", " */", "fun helper() = 1"),
    [`${K}Helper.kt`]: helper("com.example"),
    "app/src/test/kotlin/com/example/Helpers.kt": helper("com.example"),
    "app/src/androidTest/kotlin/com/example/Fixtures.kt": helper("com.example"),
    [`${K}CartTest.kt`]: helper("com.example"),
    [`${K}CartTests.kt`]: helper("com.example"),
    [`${K}Contests.kt`]: helper("com.example"),
    [`${K}TestSupport.kt`]: helper("com.example"),
    [`${K}bad/Braces.kt`]: "package com.example.bad\n\nfun f() {\n    if (x) {\n",
    [`${K}bad/Extra.kt`]: "package com.example.bad\n\nfun f() = 1\n}\n}\n",
    [`${K}bad/String.kt`]: 'package com.example.bad\n\nval s = "abc\nfun g() = 1\n',
    [`${K}bad/Raw.kt`]: 'package com.example.bad\n\nval s = """\nnever closed\nfun g() = 1\n',
    [`${K}bad/Block.kt`]: "package com.example.bad\n\n/* never closed\nfun g() = 1\n",
    [`${K}bad/Empty.kt`]: "",
    [`${K}bad/Comments.kt`]: "// nothing here\n/* but comments */\n",
  });
  const run = memod(repo.dir, "lint");
  const all = findings(run.stdout);
  const of = (file: string) => all.filter((f) => f.file === file).map((f) => [f.rule, f.line]);
  after(() => repo.cleanup());

  it("K32: tracked and untracked .kt files are indexed, and a finding prints as file:line  rule  message", () => {
    assert.equal(run.status, 1, run.stderr);
    assert.deepEqual(of(`${K}Tracked.kt`), [["malformed-tag", 4]]);
    assert.deepEqual(of(`${K}deep/Deep.kt`), [["malformed-tag", 5], ["untagged-export", 7]]);
    assert.match(run.stdout, new RegExp(`^${K}deep/Deep\\.kt:5 {2}malformed-tag {2}\\S`, "m"));
  });

  it("K32: .kts files are not read", () => {
    assert.deepEqual(all.filter((f) => f.file.endsWith(".kts")), []);
  });

  it("K35: files under src/test/ and src/androidTest/, and files named *Test.kt or *Tests.kt, need no tags; other files do", () => {
    assert.deepEqual(of("app/src/test/kotlin/com/example/Helpers.kt"), []);
    assert.deepEqual(of("app/src/androidTest/kotlin/com/example/Fixtures.kt"), []);
    assert.deepEqual([of(`${K}CartTest.kt`), of(`${K}CartTests.kt`)], [[], []]);
    for (const f of ["Helper.kt", "Contests.kt", "TestSupport.kt"]) assert.deepEqual(of(`${K}${f}`), [["untagged-export", 3]], f);
  });

  it("K36: bad Kotlin files do not make lint print on stderr, and real findings still count", () => {
    assert.equal(run.stderr, "");
    assert.deepEqual(of(`${K}Tracked.kt`), [["malformed-tag", 4]]);
  });
});

describe("K33: two .kt files that own one topic", () => {
  const dups = (files: Record<string, string>) => lintFiles(files).filter((f) => f.rule === "duplicate-owner");
  const issuer = (extra = "") => owner("com.example.session", "x-session-token", "fun issueToken() = 1", extra);
  const cache = owner("com.example.session", "x-session-token", "object SessionCache", "fun rotateToken(n: Int) = n");

  it("K33: give duplicate-owner on both when they are not linked", () => {
    const f = dups({ "app/Issuer.kt": issuer(), "app/Cache.kt": cache });
    assert.deepEqual(f.map((x) => [x.file, x.topic]).sort(), [["app/Cache.kt", "x-session-token"], ["app/Issuer.kt", "x-session-token"]]);
  });

  it("K33: give none when one imports a name of the other, or uses it in the same package, from either side", () => {
    const importing = owner("com.example.api", "x-session-token", "fun issueToken() = 1").replace("\n\n", "\n\nimport com.example.session.SessionCache\n\n");
    assert.deepEqual(dups({ "app/Issuer.kt": importing, "app/Cache.kt": cache }), []);
    assert.deepEqual(dups({ "app/Issuer.kt": issuer("fun again() = SessionCache"), "app/Cache.kt": cache }), []);
    assert.deepEqual(dups({ "app/Issuer.kt": issuer("fun again() = rotateToken(1)"), "app/Cache.kt": cache }), []);
    assert.deepEqual(dups({ "app/Issuer.kt": issuer(), "app/Cache.kt": cache.replace("fun rotateToken(n: Int) = n", "fun rotateToken(n: Int) = issueToken()") }), []);
  });

  it("K33: owners of different topics give none", () => {
    assert.deepEqual(dups({ "app/Issuer.kt": issuer(), "app/Cache.kt": owner("com.example.session", "x-session-cache", "object SessionCache") }), []);
  });
});

describe("K34: untagged-export in a changed .kt file", () => {
  const source = kt(
    "package com.example.cart",
    "",
    "import androidx.compose.runtime.Composable",
    "",
    "fun total(items: List<Int>) = items.sum()",
    "private fun hidden(items: List<Int>) = items.size",
    "interface CartSink {",
    "    fun write(item: Int)",
    "}",
    "data class CartLine(val sku: String, val qty: Int)",
    "",
    "/**",
    " * owns: [[x-cart-line-count]]",
    " */",
    "fun lineCount(items: List<Int>) = items.size",
    "",
    "@Composable",
    "fun CartScreen() {}",
  );
  const untagged = (changed?: string[]) => lintFiles({ "app/Cart.kt": source }, changed).filter((f) => f.rule === "untagged-export");

  it("K34: an untagged top-level fun is reported at its keyword line; a tagged fun, a private fun, an interface and a data class are not", () => {
    assert.deepEqual(untagged().map((f) => [f.line, f.symbol]), [[5, "total"], [18, "CartScreen"]]);
  });

  it("K34: no finding when the file is not changed", () => {
    assert.deepEqual(untagged([]), []);
  });
});

describe("K36: the reader never throws on bad input", () => {
  const inputs: [string, string][] = [
    ["unbalanced open brace", "package a\n\nfun f() {\n    if (x) {\n"],
    ["unbalanced close braces", "package a\n\nfun f() = 1\n}\n}\n}\n"],
    ["an unterminated string", 'package a\n\nval s = "abc\nfun g() = 1\n'],
    ["an unterminated raw string", 'package a\n\n/** owns: [[x-a-b]] */\nval s = """\nfun g() = 1\n'],
    ["an unterminated block comment", "package a\n\n/**\n * module: [[x-a-b]]\nfun g() = 1\n"],
    ["a template that never closes", 'package a\n\nval s = "a ${x\nfun g() = 1\n'],
    ["an unterminated char literal", "package a\n\nval c = '\nfun g() = 1\n"],
    ["a declaration cut off", "package a\n\nfun f("],
    ["a lone quote and a lone slash", '"\n/'],
    ["only a keyword", "class"],
  ];
  for (const [name, source] of inputs)
    it(`K36: ${name}`, () => {
      const r = read(source);
      assert.equal(r.file.file, "app/src/main/kotlin/com/example/ui/Report.kt");
      assert.ok(Array.isArray(r.symbols) && Array.isArray(r.problems) && Array.isArray(r.file.imports));
    });

  it("K36: an empty file and a file of only comments give no symbol, no import, no problem and no header", () => {
    for (const source of ["", "\n\n", "// one\n/* two */\n"]) {
      const r = read(source);
      assert.deepEqual([r.symbols, r.problems, r.file.imports, r.file.header], [[], [], [], undefined], JSON.stringify(source));
    }
  });
});

describe("K40: Rust and Swift files still read /// docs, and not /** */", () => {
  const owns = (topic: string) => [{ kind: "owns", topic }];
  it("K40: a Rust /// line gives its tags and a //! header, and a /** */ block gives none and no finding", () => {
    const r = extractRustRecords("src/widgets.rs", "//! module: [[x-widgets]]\nuse std::fmt;\n\n/// owns: [[x-widgets-build]]\npub fn build() {}\n\n/** owns: [[x-widgets-make]] */\npub fn make() {}\n");
    assert.equal(r.file.header?.module, "x-widgets");
    assert.deepEqual(r.file.imports.map((i) => [i.specifier, i.line]), [["std::fmt", 2]]);
    assert.deepEqual(r.symbols.map((s) => [s.symbol, s.tags]), [["build", owns("x-widgets-build")], ["make", []]]);
    assert.deepEqual(r.problems, []);
  });

  it("K40: a Swift /// line gives its tags and a header, and a /** */ block gives none, no header and no finding", () => {
    const r = extractSwiftRecords("Sources/Widgets.swift", "/// module: [[x-widgets]]\nimport Foundation\n\n/// owns: [[x-widgets-build]]\npublic func build() {}\n");
    assert.equal(r.file.header?.module, "x-widgets");
    assert.deepEqual(r.file.imports.map((i) => [i.specifier, i.line]), [["Foundation", 2]]);
    assert.deepEqual(r.symbols.map((s) => [s.symbol, s.tags]), [["build", owns("x-widgets-build")]]);
    const block = extractSwiftRecords("Sources/Widgets.swift", "/**\n * module: [[x-widgets]]\n * owns: [[x-widgets-make]]\n */\npublic func make() {}\n");
    assert.deepEqual([block.symbols[0]!.tags, block.file.header, block.problems], [[], undefined, []]);
  });
});
