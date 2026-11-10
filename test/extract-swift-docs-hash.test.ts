import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FILE, hashOf, read, tagsOf } from "./swift-support.ts";

const OWNS = [{ kind: "owns", topic: "x-widgets-build" }];

describe("S14-S18: doc comments", () => {
  it("S14: /// lines directly before a declaration give its tags in source order, and do not leak to the next one", () => {
    const source = "/// Builds one.\n/// owns: [[x-widgets-build]]\n/// post: returns a widget.\npublic func build() {}\n/// owns: [[x-widgets-limit]]\npublic let limit = 3\npublic var other = 4\n";
    assert.deepEqual(tagsOf(source, "build"), [...OWNS, { kind: "post", text: "returns a widget." }]);
    assert.deepEqual(tagsOf(source, "limit"), [{ kind: "owns", topic: "x-widgets-limit" }]);
    assert.deepEqual(tagsOf(source, "other"), []);
  });

  it("S15: attribute lines between the /// lines and the declaration keep the tags, and the symbol line is the keyword line", () => {
    const source = "let before = 1\n\n/// owns: [[x-widgets-build]]\n@MainActor\n@available(iOS 17, *)\npublic func build() {}\n";
    const s = read(source).symbols.find((x) => x.symbol === "build")!;
    assert.deepEqual(s.tags, OWNS);
    assert.equal(s.line, 6);
  });

  it("S15: a malformed tag above attribute lines is reported at its own file line", () => {
    const r = read("let before = 1\n/// Builds.\n/// boundary: maybe\n@MainActor\n@objc\npublic func build() {}\n");
    assert.deepEqual(r.problems.map((p) => [p.rule, p.line]), [["malformed-tag", 3]]);
  });

  const detached: [string, string][] = [
    ["a blank line", "/// owns: [[x-widgets-build]]\n\npublic func build() {}\n"],
    ["a // comment", "/// owns: [[x-widgets-build]]\n// note\npublic func build() {}\n"],
    ["a blank line between the doc block and an attribute", "/// owns: [[x-widgets-build]]\n\n@MainActor\npublic func build() {}\n"],
    ["a blank line between an attribute and the declaration", "/// owns: [[x-widgets-build]]\n@MainActor\n\npublic func build() {}\n"],
    ["a // comment between an attribute and the declaration", "/// owns: [[x-widgets-build]]\n@MainActor\n// note\npublic func build() {}\n"],
    ["a //// line", "/// owns: [[x-widgets-build]]\n//// plain\npublic func build() {}\n"],
  ];
  for (const [name, source] of detached)
    it(`S16: ${name} between them detaches the tags`, () => {
      assert.deepEqual(tagsOf(source, "build"), []);
    });

  it("S17: a malformed tag gives one malformed-tag finding at its file line", () => {
    const r = read("let before = 1\n\n/// Builds one.\n/// owns: [[x-widgets-build]]\n/// boundary: maybe\npublic func build() {}\n");
    assert.deepEqual(r.problems.map((p) => [p.rule, p.file, p.line]), [["malformed-tag", FILE, 5]]);
    assert.deepEqual(read("/// owns: not-a-topic\npublic func build() {}\n").problems.map((p) => [p.rule, p.line]), [["malformed-tag", 1]]);
  });

  it("S17: prose lines and unknown keys are ignored, with no finding", () => {
    const source = "/// Builds a widget. Note: this is prose.\n/// See also: the manual\n/// returns: a widget\n/// owns: [[x-widgets-build]]\n/// url: https://example.com/a\npublic func build() {}\n";
    assert.deepEqual(read(source).problems, []);
    assert.deepEqual(tagsOf(source, "build"), OWNS);
  });

  it("S18: //// is a plain comment: no tags and no finding, and it adds nothing to a real doc block", () => {
    const plain = read("//// owns: [[x-widgets-build]]\n//// boundary: maybe\npublic func build() {}\n");
    assert.deepEqual([plain.symbols[0]!.tags, plain.problems], [[], []]);
    assert.deepEqual(tagsOf("//// owns: [[x-widgets-fake]]\n/// owns: [[x-widgets-build]]\npublic func build() {}\n", "build"), OWNS);
  });

  it("S18: /** */ doc blocks give no tags, no header and no finding (not supported)", () => {
    const one = read("/** owns: [[x-widgets-build]] */\npublic func build() {}\n");
    assert.deepEqual([one.symbols[0]!.tags, one.problems], [[], []]);
    const block = read("/**\n * module: [[x-widgets]]\n * owns: [[x-widgets-build]]\n * boundary: maybe\n */\npublic func build() {}\n");
    assert.deepEqual([block.symbols[0]!.tags, block.problems, block.file.header], [[], [], undefined]);
  });
});

const tagged = (decl: string, doc = "") => `/// owns: [[x-books-net-position]]\n/// verified: ledger-proof\n${doc}${decl}\n`;
const swap = (text: string, from: string, to: string) => {
  assert.equal(text.split(from).length - 1, 1, `${JSON.stringify(from)} must occur once`);
  return text.replace(from, to);
};
const FUNC = "public func balance(deposits: [Int], fees: [Int]) -> Int {\n    let gross = deposits.reduce(0, +)\n    return gross - fees.reduce(0, +)\n}";
const OTHER = "public func audit() -> Int { 1 }\n";

describe("S19-S23: code hash", () => {
  it("S19: a declaration with a verified: tag carries a 16-digit hex codeHash; others carry none", () => {
    const source = `${tagged(FUNC)}\n/// owns: [[x-books-audit-count]]\n${OTHER}\npublic let bare = 1\n`;
    assert.match(hashOf(source, "balance")!, /^[0-9a-f]{16}$/);
    const audit = read(source).symbols.find((s) => s.symbol === "audit")!;
    const bare = read(source).symbols.find((s) => s.symbol === "bare")!;
    assert.equal("codeHash" in audit || "codeHash" in bare, false);
  });

  it("S19: the hash does not depend on the symbol alone: two bodies give two hashes", () => {
    assert.notEqual(hashOf(tagged("public let a = 1"), "a"), hashOf(tagged("public let b = 2"), "b"));
  });

  const unchanged: [string, string][] = [
    ["a doc line is added", tagged(FUNC, "/// post: returns cents\n")],
    ["the owns topic is reworded", tagged(FUNC).replace("x-books-net-position", "x-books-ledger-total")],
    ["an attribute line is added above the declaration", tagged(FUNC, "@MainActor\n")],
    ["another declaration is added above", `${OTHER}\n${tagged(FUNC)}`],
    ["another declaration below it changes", `${tagged(FUNC)}\n${swap(OTHER, "{ 1 }", "{ 2 }")}`],
  ];
  for (const [name, source] of unchanged)
    it(`S20: the hash stays the same when ${name}`, () => {
      assert.equal(hashOf(source, "balance"), hashOf(`${tagged(FUNC)}\n${OTHER}`, "balance"));
    });

  const changed: [string, string][] = [
    ["in the signature", swap(FUNC, "fees: [Int]", "fee: [Int]")],
    ["in the body", swap(FUNC, "let gross", "let gros")],
    ["on the last line of the body", swap(FUNC, "return gross - fees", "return gross + fees")],
    ["on the last character of the last body line", swap(FUNC, "+)\n}", "+]\n}")],
  ];
  for (const [name, decl] of changed)
    it(`S21: the hash changes when one character changes ${name}`, () => {
      assert.notEqual(hashOf(tagged(decl), "balance"), hashOf(tagged(FUNC), "balance"));
    });

  it("S21: the hash changes when the one-line body of a function changes", () => {
    assert.notEqual(hashOf(tagged("public func one() -> Int { return 1 }"), "one"), hashOf(tagged("public func one() -> Int { return 2 }"), "one"));
  });

  /** [name, declaration, a change inside it, a change after it]. */
  const covered: [string, string, [string, string], string][] = [
    ["a function with a multi-line parameter list", "public func configure(\n    name: String,\n    retries: Int\n) -> Int {\n    return retries\n}", ["retries: Int\n", "retries: Int8\n"], "public func z() {}"],
    ["a function whose last parameter is a default closure", "public func run(done: () -> Void = { print(1) }) {\n    work()\n}", ["work()", "wark()"], "public func z() {}"],
    ["a one-line let", "public let limit = 10", ["10", "11"], "public let z = 1"],
    ["a computed var on one line", "public var total: Int { 1 }", ["{ 1 }", "{ 2 }"], "public let z = 1"],
    ["a computed var over several lines", "public var total: Int {\n    let a = 1\n    return a\n}", ["return a", "return b"], "public let z = 1"],
    ["a let with a multi-line array", "public let ports = [\n    80,\n    443,\n]", ["443", "444"], "public let z = 1"],
    ["a let with a multi-line call", 'public let client = Client(\n    host: "example.com",\n    port: 443\n)', ["port: 443", "port: 444"], "public let z = 1"],
    ["a let with a multi-line dictionary", 'public let codes = [\n    "ok": 200,\n    "gone": 410\n]', ["410", "411"], "public let z = 1"],
    ["a type with nested braces, change deep inside", "public struct Config {\n    struct Inner {\n        var v = 1\n    }\n    func method() { if true { print(1) } }\n}", ["var v = 1", "var v = 2"], "public func z() {}"],
    ["a type with nested braces, change in its last member", "public struct Config {\n    struct Inner {\n        var v = 1\n    }\n    func method() { if true { print(1) } }\n}", ["print(1)", "print(2)"], "public func z() {}"],
  ];
  for (const [name, decl, [from, to], after] of covered)
    it(`S22: the hash covers ${name}`, () => {
      const symbol = /(?:func|let|var|struct) (\w+)/.exec(decl)![1]!;
      const base = hashOf(`${tagged(decl)}${after}\n`, symbol);
      assert.match(base!, /^[0-9a-f]{16}$/);
      assert.notEqual(hashOf(`${tagged(swap(decl, from, to))}${after}\n`, symbol), base, "a change inside the declaration");
      assert.equal(hashOf(`${tagged(decl)}${after} // later\n`, symbol), base, "a change after the declaration");
    });

  it("S23: known limit: a value that continues on the next line with no open bracket is hashed only to the end of its first line", () => {
    const hash = (decl: string) => hashOf(`${tagged(decl)}public func z() {}\n`, "a");
    const base = hash("public let a = b\n    + c");
    assert.equal(hash("public let a = b\n    + d"), base, "the continuation line is outside the hash");
    assert.notEqual(hash("public let a = e\n    + c"), base, "the first line is inside the hash");
  });
});
