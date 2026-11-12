import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { importLinked, rustImportTargets } from "../src/imports.pure.ts";
import { lint } from "../src/lint.pure.ts";
import type { FileRecord, Index } from "../src/types.ts";
import { extractRecords } from "../src/extract.pure.ts";
import { extractZigRecords } from "../src/extract-zig.pure.ts";
import { importsOf, lines, read } from "./rust-support.ts";

describe("R26: a use gives one import per path", () => {
  const cases: [string, string, string[]][] = [
    ["a plain path", "use crate::a::b::C;", ["crate::a::b::C"]],
    ["a group", "use crate::a::{b::C, d};", ["crate::a::b::C", "crate::a::d"]],
    ["nested groups", "use crate::a::{b::{C, D}, e::{self, F}};", ["crate::a::b::C", "crate::a::b::D", "crate::a::e", "crate::a::e::F"]],
    ["as, dropped", "use crate::a::B as Bee;", ["crate::a::B"]],
    ["as in a group", "use crate::a::{B as Bee, c as see};", ["crate::a::B", "crate::a::c"]],
    ["self in a group names the prefix", "use crate::a::{self, B};", ["crate::a", "crate::a::B"]],
    ["a glob", "use crate::a::*;", ["crate::a"]],
    ["a glob in a group", "use crate::a::{b::*, C};", ["crate::a::b", "crate::a::C"]],
    ["a group over several lines with a trailing comma", "use crate::a::{\n    b::C,\n    d,\n};", ["crate::a::b::C", "crate::a::d"]],
    ["an external crate", "use std::{fmt, io::Write};", ["std::fmt", "std::io::Write"]],
    ["super and self paths", "use super::d::X;\nuse self::e::Y;", ["super::d::X", "self::e::Y"]],
  ];
  for (const [name, source, expected] of cases)
    it(`R26: ${name}`, () => {
      assert.deepEqual(importsOf(source).sort(), [...expected].sort());
      assert.ok(read(source).file.imports.every((i) => i.typeOnly === false));
    });

  it("R26: an import is at the line of its use, and imports come in line order", () => {
    const r = read(lines("//! module: [[x-widgets]]", "", "use crate::a::B;", "pub fn f() {}", "use crate::c::{", "    D,", "    E,", "};"));
    assert.deepEqual(r.file.imports.map((i) => [i.specifier, i.line]), [["crate::a::B", 3], ["crate::c::D", 5], ["crate::c::E", 5]]);
  });
});

describe("R27-R28: which use and mod lines count", () => {
  it("R27: pub use, pub(crate) use and a use in a function body count; mod x; is self::x; an inline mod gives none", () => {
    const source = lines(
      "pub use crate::a::B;",
      "pub(crate) use crate::c::D;",
      "pub fn f() {",
      "    use crate::inner::Local;",
      "}",
      "mod declared;",
      "pub mod open;",
      "mod inline { pub fn x() {} }",
    );
    const r = read(source).file.imports.map((i) => [i.specifier, i.line]);
    assert.deepEqual(r.sort(), [["crate::a::B", 1], ["crate::c::D", 2], ["crate::inner::Local", 4], ["self::declared", 6], ["self::open", 7]].sort());
    assert.ok(!r.some(([s]) => s === "self::inline"));
  });

  it("R28: use text in strings, raw strings, comments and doc comments is not an import", () => {
    const source = lines(
      "// use crate::commented::A;",
      "/// use crate::documented::A;",
      "/* use crate::blocked::A; */",
      'const S: &str = "use crate::instring::A;";',
      'const R: &str = r#"use crate::inraw::A; mod inraw;"#;',
      "//! use crate::header::A;",
      "// mod commented;",
      "use crate::real::A;",
    );
    assert.deepEqual(read(source).file.imports.map((i) => [i.specifier, i.line]), [["crate::real::A", 8]]);
  });
});

const fileOf = (name: string, ...specifiers: string[]): FileRecord => ({ file: name, header: undefined, imports: specifiers.map((specifier, n) => ({ specifier, line: n + 1, typeOnly: false })) });
const linked = (from: string, specifier: string, to: string) => importLinked({ files: [fileOf(from, specifier)], symbols: [], members: [], problems: [] }, from, to);

describe("R29-R31: Rust use paths link files", () => {
  const links: [string, string, string[]][] = [
    ["src/a/b.rs", "crate::c::Thing", ["src/c.rs", "src/c/mod.rs"]],
    ["src/a/b.rs", "crate::c", ["src/c.rs", "src/c/mod.rs"]],
    ["src/a/b.rs", "crate::c::d::Thing", ["src/c/d.rs", "src/c/d/mod.rs"]],
    ["src/a/b.rs", "super::d::X", ["src/a/d.rs"]],
    ["src/a/b.rs", "self::e::Y", ["src/a/b/e.rs"]],
    ["src/a/b.rs", "self::e", ["src/a/b/e.rs", "src/a/b/e/mod.rs"]],
    ["src/a/mod.rs", "self::f::Z", ["src/a/f.rs"]],
    ["src/a/mod.rs", "super::g::Z", ["src/g.rs"]],
    ["src/a/b.rs", "super::super::x::T", ["src/x.rs"]],
    ["src/a/b.rs", "crate::Top", ["src/lib.rs", "src/main.rs"]],
    ["src/lib.rs", "self::top::T", ["src/top.rs"]],
    ["lib/a.rs", "crate::b::T", ["lib/b.rs"]],
  ];
  for (const [from, specifier, targets] of links)
    for (const to of targets)
      it(`R29: ${from} with use ${specifier} links to ${to}, from either side`, () => {
        assert.equal(linked(from, specifier, to), true);
        const index: Index = { files: [fileOf(from, specifier), fileOf(to)], symbols: [], members: [], problems: [] };
        assert.equal(importLinked(index, to, from), true);
      });

  it("R29: mod e; (the import self::e) in src/a/b.rs links to src/a/b/e.rs", () => {
    const r = read("mod e;\n", "src/a/b.rs");
    const index: Index = { files: [r.file, fileOf("src/a/b/e.rs")], symbols: [], members: [], problems: [] };
    assert.equal(importLinked(index, "src/a/b.rs", "src/a/b/e.rs"), true);
    assert.equal(importLinked(index, "src/a/b.rs", "src/a/e.rs"), false);
  });

  it("R29: a use path does not link to files of another module", () => {
    assert.equal(linked("src/a/b.rs", "crate::c::Thing", "src/other.rs"), false);
    assert.equal(linked("src/a/b.rs", "crate::c::Thing", "src/a/c.rs"), false);
    assert.equal(linked("src/a/b.rs", "super::d::X", "src/d.rs"), false);
    assert.equal(linked("src/a/b.rs", "self::e::Y", "src/a/e.rs"), false);
    assert.equal(linked("src/a/b.rs", "crate::Top", "src/a/lib.rs"), false);
  });

  it("R29: a super above the crate root links to no file", () => {
    assert.equal(linked("src/lib.rs", "super::x::T", "src/x.rs"), false);
    assert.deepEqual(rustImportTargets("src/lib.rs", "super::x::T"), []);
  });

  it("R30: std, core and external crates link to no file, even when a file has their name", () => {
    for (const specifier of ["std::fmt", "core::mem::swap", "serde::Serialize", "std"])
      for (const to of ["src/std.rs", "src/std/mod.rs", "src/serde.rs", "src/core.rs", "src/fmt.rs", "src/lib.rs"]) {
        assert.equal(linked("src/a/b.rs", specifier, to), false, `${specifier} -> ${to}`);
      }
    assert.deepEqual(rustImportTargets("src/a/b.rs", "std::fmt"), []);
    assert.deepEqual(rustImportTargets("src/a/b.rs", "serde::Serialize"), []);
  });

  it("R30: a file that is not .rs gets no Rust targets", () => {
    assert.deepEqual(rustImportTargets("src/a/b.ts", "crate::c::Thing"), []);
    assert.deepEqual(rustImportTargets("src/a/b.zig", "self::e"), []);
  });

  it("R31: in a workspace, crate:: starts at the src folder of the crate that holds the file", () => {
    const targets = rustImportTargets("crates/x/src/a.rs", "crate::b::T");
    assert.ok(targets.includes("crates/x/src/b.rs"), targets.join(","));
    assert.ok(targets.includes("crates/x/src/b/mod.rs"), targets.join(","));
    assert.ok(!targets.includes("src/b.rs"), targets.join(","));
    assert.ok(!targets.includes("crates/y/src/b.rs"), targets.join(","));
    assert.equal(linked("crates/x/src/a.rs", "crate::b::T", "crates/x/src/b.rs"), true);
    assert.equal(linked("crates/x/src/a.rs", "crate::b::T", "crates/y/src/b.rs"), false);
    assert.equal(linked("crates/x/src/a.rs", "crate::b::T", "src/b.rs"), false);
    assert.ok(rustImportTargets("crates/x/src/a.rs", "crate::Top").includes("crates/x/src/lib.rs"));
  });
});

describe("R32: a pure Rust file may use only the paths its header lists", () => {
  const index = (source: string): Index => {
    const r = read(source, "src/pure.rs");
    return { files: [r.file], symbols: r.symbols.filter((s) => !s.member), members: r.symbols.filter((s) => s.member), problems: r.problems };
  };
  const header = (imports: string) => lines("//! module: [[x-widgets]]", "//! boundary: pure", `//! imports: ${imports}`, "");
  const run = (source: string) => lint({ index: index(source), changedPremises: new Set(), changedFiles: new Set(), checks: {} });

  it("R32: a use of a listed path, and a group that expands to listed paths, give no boundary-violation", () => {
    assert.deepEqual(run(`${header("crate::a::b::C, std::fmt")}use crate::a::b::C;\nuse std::fmt;\n`), []);
    assert.deepEqual(run(`${header("crate::a::b::C, crate::a::d")}use crate::a::{b::C, d};\n`), []);
  });

  it("R32: a use path that the header does not list gives boundary-violation at its line", () => {
    const f = run(`${header("crate::a::b::C")}use crate::a::b::C;\nuse crate::a::b::Other;\nuse std::io;\n`);
    assert.deepEqual(f.map((x) => [x.rule, x.line]), [["boundary-violation", 6], ["boundary-violation", 7]]);
  });

  it("R32: a mod x; declaration is an import that the header must list, and an impure file is not checked", () => {
    assert.deepEqual(run(`${header("none")}mod helper;\n`).map((x) => [x.rule, x.line]), [["boundary-violation", 5]]);
    assert.deepEqual(run(`${header("self::helper")}mod helper;\n`), []);
    assert.deepEqual(run("//! module: [[x-widgets]]\n//! boundary: io\nuse std::io;\n"), []);
  });
});

describe("R33: TypeScript and Zig linking do not change", () => {
  it("R33: relative TypeScript imports and Zig @import paths still link, and Rust-looking paths in them do not", () => {
    const ts = extractRecords("src/a.ts", 'import { b } from "./b.ts";\nimport { c } from "crate::c";\nimport { d } from "self::d";\n');
    const zig = extractZigRecords("src/main.zig", 'const s = @import("store.zig");\nconst t = @import("std");\n');
    const index: Index = { files: [ts.file, zig.file, fileOf("src/b.ts"), fileOf("src/store.zig"), fileOf("src/c.ts"), fileOf("src/c.rs"), fileOf("src/d.ts"), fileOf("src/a/d.ts")], symbols: [], members: [], problems: [] };
    assert.equal(importLinked(index, "src/a.ts", "src/b.ts"), true);
    assert.equal(importLinked(index, "src/store.zig", "src/main.zig"), true);
    for (const to of ["src/c.ts", "src/c.rs", "src/d.ts", "src/a/d.ts"]) assert.equal(importLinked(index, "src/a.ts", to), false, to);
    assert.equal(importLinked(index, "src/main.zig", "src/lib.rs"), false);
  });
});
