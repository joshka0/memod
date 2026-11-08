import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extractRecords } from "../src/extract.pure.ts";

const SOURCE = `/**
 * module: [[x-widgets]]
 * boundary: pure
 * imports: node:path
 * premise: 55+1
 */
import path from "node:path";

/**
 * owns: [[x-widgets-build]]
 * post: builds a widget.
 */
export function buildWidget(name: string): string {
  function inner(): string { return name; }
  return path.join(inner());
}

/**
 * owns: [[x-widgets-registry]]
 */
export class Registry {}

/** owns: [[x-widgets-limit]] */
export const LIMIT = 3;

function helperWithoutDoc(): number { return 1; }

const privateValue = 2;
`;

describe("extractRecords", () => {
  const { symbols, file, problems } = extractRecords("src/widgets.pure.ts", SOURCE);

  it("post: one SymbolRecord per top-level function, class, and variable, none for nested functions", () => {
    assert.deepEqual(
      symbols.map((s) => [s.symbol, s.exported, s.file]).sort(),
      [
        ["LIMIT", true, "src/widgets.pure.ts"],
        ["Registry", true, "src/widgets.pure.ts"],
        ["buildWidget", true, "src/widgets.pure.ts"],
        ["helperWithoutDoc", false, "src/widgets.pure.ts"],
        ["privateValue", false, "src/widgets.pure.ts"],
      ],
    );
    assert.deepEqual(problems, []);
  });

  it("post: a symbol carries the tags of its leading doc comment", () => {
    const build = symbols.find((s) => s.symbol === "buildWidget")!;
    assert.deepEqual(build.tags, [
      { kind: "owns", topic: "x-widgets-build" },
      { kind: "post", text: "builds a widget." },
    ]);
    assert.deepEqual(symbols.find((s) => s.symbol === "Registry")!.tags, [{ kind: "owns", topic: "x-widgets-registry" }]);
    assert.deepEqual(symbols.find((s) => s.symbol === "LIMIT")!.tags, [{ kind: "owns", topic: "x-widgets-limit" }]);
  });

  it("post: a symbol without its own doc comment gets no tags, not an earlier comment's tags", () => {
    assert.deepEqual(symbols.find((s) => s.symbol === "helperWithoutDoc")!.tags, []);
    assert.deepEqual(symbols.find((s) => s.symbol === "privateValue")!.tags, []);
  });

  it("post: symbol lines are 1-based lines of the declaration in the file", () => {
    const line = (name: string) => symbols.find((s) => s.symbol === name)!.line;
    const lines = SOURCE.split("\n");
    for (const name of ["buildWidget", "Registry", "LIMIT", "helperWithoutDoc", "privateValue"]) {
      assert.ok(lines[line(name) - 1]!.includes(name), `${name} is on line ${line(name)}`);
    }
  });

  it("post: the file header is the first doc comment when it holds a module tag", () => {
    assert.ok(file.header !== undefined);
    assert.equal(file.header.module, "x-widgets");
    assert.equal(file.header.pure, true);
    assert.deepEqual(file.header.allowedImports, ["node:path"]);
    assert.deepEqual(file.header.tags.filter((t) => t.kind === "premise"), [{ kind: "premise", ref: "55+1" }]);
  });

  it("post: no header when the first doc comment lacks a module tag, even if a later one has it", () => {
    const r = extractRecords(
      "src/late.ts",
      "/**\n * owns: [[x-first-thing]]\n */\nexport function a() {}\n\n/**\n * module: [[x-late]]\n */\nexport function b() {}\n",
    );
    assert.equal(r.file.header, undefined);
  });

  it("post: no header when the file has no doc comment at all", () => {
    assert.equal(extractRecords("src/plain.ts", "export const A = 1;\n").file.header, undefined);
  });

  it("post: a header with boundary io is not pure", () => {
    const r = extractRecords("src/io.ts", "/**\n * module: [[x-io]]\n * boundary: io\n */\nexport const A = 1;\n");
    assert.equal(r.file.header?.pure, false);
  });
});

describe("extractRecords on bad input", () => {
  it("post: a parse error becomes a parse-error Finding for the file, and extraction does not throw", () => {
    const r = extractRecords("src/broken.ts", "export function (\n  const = ;\n");
    assert.ok(r.problems.length >= 1);
    assert.ok(r.problems.every((p) => p.file === "src/broken.ts"));
    assert.ok(r.problems.some((p) => p.rule === "parse-error" && p.line >= 1));
  });

  it("post: a malformed tag becomes a malformed-tag Finding and extraction does not throw", () => {
    const r = extractRecords(
      "src/bad-tag.ts",
      "/**\n * owns: [[x-ok-thing]]\n * boundary: sometimes\n */\nexport function f() {}\n",
    );
    const bad = r.problems.filter((p) => p.rule === "malformed-tag");
    assert.equal(bad.length, 1);
    assert.equal(bad[0]!.file, "src/bad-tag.ts");
    assert.equal(bad[0]!.line, 3);
  });

  for (const [name, source] of [
    ["empty source", ""],
    ["unterminated doc comment", "/**\n * owns: [[x-a-b]]\n"],
    ["control characters", "\u0000\u0001\u0002 export"],
    ["unterminated string", 'export const A = "abc\n'],
  ] as const) {
    it(`post: extraction never throws on bad input (${name})`, () => {
      assert.doesNotThrow(() => extractRecords("src/odd.ts", source));
    });
  }
});
