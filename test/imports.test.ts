import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { importLinked, resolveImport } from "../src/imports.pure.ts";
import type { FileRecord, Index } from "../src/types.ts";

describe("resolveImport", () => {
  const cases: [string, string, string][] = [
    ["src/a.ts", "./b.ts", "src/b.ts"],
    ["src/a.ts", "./sub/b.ts", "src/sub/b.ts"],
    ["src/sub/a.ts", "../b.ts", "src/b.ts"],
    ["src/sub/deep/a.ts", "../../b.ts", "src/b.ts"],
    ["a.ts", "./b.ts", "b.ts"],
  ];
  for (const [from, specifier, expected] of cases) {
    it(`post: resolves ${specifier} against the folder of ${from}, in POSIX form`, () => {
      assert.equal(resolveImport(from, specifier), expected);
    });
  }

  for (const specifier of ["node:fs", "oxc-parser", "@types/node", "fs/promises"]) {
    it(`post: returns undefined for the package specifier ${specifier}`, () => {
      assert.equal(resolveImport("src/a.ts", specifier), undefined);
    });
  }
});

function file(name: string, imports: { specifier: string; typeOnly?: boolean }[]): FileRecord {
  return {
    file: name,
    header: undefined,
    imports: imports.map((i, n) => ({ specifier: i.specifier, line: n + 1, typeOnly: i.typeOnly ?? false })),
  };
}
const indexOf = (...files: FileRecord[]): Index => ({ files, symbols: [], members: [], problems: [] });

describe("importLinked", () => {
  const index = indexOf(
    file("src/a.ts", [{ specifier: "./b.ts" }, { specifier: "node:fs" }]),
    file("src/b.ts", []),
    file("src/c.ts", [{ specifier: "./types.ts", typeOnly: true }]),
    file("src/types.ts", []),
    file("src/sub/d.ts", [{ specifier: "../a.ts" }]),
    file("src/e.ts", [{ specifier: "./c.ts" }]),
    file("src/unrelated.ts", []),
  );

  it("post: true when either file imports the other directly, in both argument orders", () => {
    assert.equal(importLinked(index, "src/a.ts", "src/b.ts"), true);
    assert.equal(importLinked(index, "src/b.ts", "src/a.ts"), true);
  });

  it("post: type-only imports count as links", () => {
    assert.equal(importLinked(index, "src/c.ts", "src/types.ts"), true);
    assert.equal(importLinked(index, "src/types.ts", "src/c.ts"), true);
  });

  it("post: an import from another folder links the resolved files", () => {
    assert.equal(importLinked(index, "src/sub/d.ts", "src/a.ts"), true);
  });

  it("post: files with no import between them are not linked", () => {
    assert.equal(importLinked(index, "src/a.ts", "src/unrelated.ts"), false);
    assert.equal(importLinked(index, "src/b.ts", "src/c.ts"), false);
  });

  it("post: only a direct import links; a chain through a third file does not", () => {
    // e -> c -> types: e and types are two hops apart.
    assert.equal(importLinked(index, "src/e.ts", "src/types.ts"), false);
    // d -> a -> b: d and b are two hops apart.
    assert.equal(importLinked(index, "src/sub/d.ts", "src/b.ts"), false);
  });

  it("post: importing a package does not link a file to any other file", () => {
    assert.equal(importLinked(index, "src/a.ts", "node:fs"), false);
  });
});
