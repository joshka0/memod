import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { extractRecords } from "../src/extract.pure.ts";
import { command, destinations, error, graph, imports, inRepo, ok, owner, rows, use, value, VIEW_FILES } from "./graph-test-support.ts";
import { eventLogPath, findings, write } from "./support.ts";

const explanation = "distance 1 imports it directly, distance n through n-1 other files";
const CHAIN = {
  "src/a.ts": use("./b.ts") + value("a"),
  "src/b.ts": use("./c.ts") + value("b"),
  "src/c.ts": value("c"),
};
const unknown = (arg: string) => `no indexed file or owned topic is named ${arg}`;
const pathText = (files: string[]) => `${files.length - 1} import step${files.length === 2 ? "" : "s"} from ${files[0]} to ${files.at(-1)}; each file imports the next:\n${files.join("\n")}\n`;

describe("memod graph JSON", () => {
  it("G1 G2 G3 G4 G5 G6 G7: exact nodes, import metadata and line-ordered ownership", () => {
    inRepo({
      "src/a.ts": '/**\n * module: [[x-module-only]]\n */\nimport fs from "node:fs";\nimport "./b.ts";\n' + owner("x-graph-shared") + "export function first() {}\n" + owner("x-graph-shared") + "export function second() {}\n",
      "src/b.ts": 'import fs from "node:fs";\n',
      "test/a.test.ts": "export const test = 1;\n",
      "data.json": "{}\n",
    }, (dir) => {
      const r = command(dir, "graph");
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stderr, "");
      const g = JSON.parse(r.stdout);
      assert.deepEqual(Object.keys(g).sort(), ["edges", "nodes"]);
      assert.deepEqual(g.nodes, [
        { id: "file:src/a.ts", kind: "file", name: "src/a.ts" },
        { id: "file:src/b.ts", kind: "file", name: "src/b.ts" },
        { id: "file:test/a.test.ts", kind: "file", name: "test/a.test.ts" },
        { id: "package:node:fs", kind: "package", name: "node:fs" },
        { id: "symbol:src/a.ts#first", kind: "symbol", name: "src/a.ts#first", line: 9, endLine: 9 },
        { id: "symbol:src/a.ts#second", kind: "symbol", name: "src/a.ts#second", line: 13, endLine: 13 },
        { id: "symbol:test/a.test.ts#test", kind: "symbol", name: "test/a.test.ts#test", line: 1, endLine: 1 },
        { id: "topic:x-graph-shared", kind: "topic", name: "x-graph-shared" },
      ]);
      assert.deepEqual(g.edges, [
        { kind: "imports", from: "file:src/a.ts", to: "file:src/b.ts", specifier: "./b.ts", line: 5, typeOnly: false },
        { kind: "imports", from: "file:src/a.ts", to: "package:node:fs", specifier: "node:fs", line: 4, typeOnly: false },
        { kind: "imports", from: "file:src/b.ts", to: "package:node:fs", specifier: "node:fs", line: 1, typeOnly: false },
        { kind: "owns", from: "file:src/a.ts", to: "topic:x-graph-shared", symbols: ["first", "second"] },
      ]);
      const ids = new Set(g.nodes.map((n: { id: string }) => n.id));
      for (const e of g.edges) assert.ok(ids.has(e.from) && ids.has(e.to));
    });
  });

  it("G8: an empty source index is exactly pretty-printed empty JSON", () => {
    inRepo({ "README.md": "No sources\n" }, (dir) => ok(dir, ["graph"], JSON.stringify({ nodes: [], edges: [] }, null, 2) + "\n"));
  });

  it("G9 G10 G11 G12 G45: repeated runs and reversed creation order preserve graph, uses and tied path bytes", () => {
    const files = {
      "src/z.ts": value("z"),
      "src/c.ts": use("./z.ts") + value("c"),
      "src/b.ts": use("./z.ts") + value("b"),
      "src/a.ts": use("./c.ts") + use("./b.ts") + value("a"),
    };
    inRepo(files, (first) => inRepo(Object.fromEntries(Object.entries(files).reverse()), (reversed) => {
      for (const args of [["graph"], ["uses", "src/z.ts"], ["path", "src/a.ts", "src/z.ts"]]) {
        const r = command(first, ...args);
        assert.equal(r.status, 0, r.stderr);
        assert.deepEqual(command(first, ...args), r);
        assert.deepEqual(command(reversed, ...args), r);
      }
      ok(first, ["path", "src/a.ts", "src/z.ts"], pathText(["src/a.ts", "src/b.ts", "src/z.ts"]));
      const g = graph(first);
      assert.deepEqual(g.nodes.map((n) => n.id), [...g.nodes.map((n) => n.id)].sort());
      assert.deepEqual(g.edges.map((e) => [e.kind, e.from, e.to]), [
        ["imports", "file:src/a.ts", "file:src/b.ts"], ["imports", "file:src/a.ts", "file:src/c.ts"],
        ["imports", "file:src/b.ts", "file:src/z.ts"], ["imports", "file:src/c.ts", "file:src/z.ts"],
        ["owns", "file:src/a.ts", "topic:x-graph-a"], ["owns", "file:src/b.ts", "topic:x-graph-b"],
        ["owns", "file:src/c.ts", "topic:x-graph-c"], ["owns", "file:src/z.ts", "topic:x-graph-z"],
      ]);
    }));
  });
});

describe("real CLI language import edges", () => {
  it("G13: TypeScript ./ and ../ paths resolve to indexed files with value metadata", () => {
    inRepo({ ...CHAIN, "src/sub/d.ts": use("../c.ts") + value("d") }, (dir) => {
      const g = graph(dir);
      assert.deepEqual(imports(g, "src/a.ts"), [{ kind: "imports", from: "file:src/a.ts", to: "file:src/b.ts", specifier: "./b.ts", line: 1, typeOnly: false }]);
      assert.deepEqual(destinations(g, "src/sub/d.ts"), ["file:src/c.ts"]);
    });
  });

  it("G14 G17 G50: type and value imports stay separate, count as lint links, and traversal lists the importer once", () => {
    inRepo({
      "src/a.ts": use("./b.ts") + value("a"),
      "src/b.ts": 'import type { T } from "./t.ts";\nimport { t } from "./t.ts";\n' + value("b", "x-graph-shared"),
      "src/t.ts": "export interface T { n: number }\n" + value("t", "x-graph-shared"),
    }, (dir) => {
      assert.deepEqual(imports(graph(dir), "src/b.ts").map((e) => [e.line, e.typeOnly]), [[1, true], [2, false]]);
      assert.deepEqual(rows(dir, "uses", "src/t.ts"), [[1, "src/b.ts"], [2, "src/a.ts"]]);
      ok(dir, ["path", "src/a.ts", "src/t.ts"], pathText(["src/a.ts", "src/b.ts", "src/t.ts"]));
      assert.deepEqual(findings(command(dir, "lint").stdout).filter((f) => f.rule === "duplicate-owner"), []);
    });
    // There must also be a route supported by a type-only import alone.
    inRepo({ "a.ts": 'import type { T } from "./t.ts";\n' + value("a", "x-graph-shared"), "t.ts": owner("x-graph-shared") + "export interface T {}\n" }, (dir) => {
      assert.deepEqual(rows(dir, "uses", "t.ts"), [[1, "a.ts"]]);
      ok(dir, ["path", "a.ts", "t.ts"], pathText(["a.ts", "t.ts"]));
      assert.deepEqual(findings(command(dir, "lint").stdout).filter((f) => f.rule === "duplicate-owner"), []);
    });
  });

  it("G15 G40 G50: a shared package does not connect files and is not a traversal target", () => {
    inRepo({ "a.ts": use("node:fs") + value("a"), "b.ts": use("node:fs") + value("b") }, (dir) => {
      assert.deepEqual(graph(dir).nodes.filter((n) => n.kind === "package"), [{ id: "package:node:fs", kind: "package", name: "node:fs" }]);
      ok(dir, ["uses", "a.ts"], "no indexed file imports a.ts, directly or through other files\n");
      error(dir, ["uses", "node:fs"], unknown("node:fs"));
      error(dir, ["path", "a.ts", "b.ts"], "a.ts does not import b.ts, directly or through other files");
      error(dir, ["path", "a.ts", "node:fs"], "no indexed file is named node:fs");
    });
  });

  for (const c of ["src/c.rs", "src/c/mod.rs"]) it(`G18 G19 G28: Rust resolution including root candidates and no self edge (${c})`, () => {
    inRepo({
      "src/a/b.rs": "use crate::c::Thing;\nuse super::d::X;\nuse self::e::Y;\nmod e;\nuse self::Local;\npub struct Local;\n",
      [c]: "pub struct Thing;\n", "src/a/d.rs": "pub struct X;\n", "src/a/b/e.rs": "pub struct Y;\n", "src/lib.rs": "pub fn root() {}\n",
    }, (dir) => {
      assert.deepEqual(destinations(graph(dir), "src/a/b.rs"), ["file:src/a/b/e.rs", "file:src/a/b/e.rs", "file:src/a/d.rs", `file:${c}`, "file:src/lib.rs"].sort());
    });
  });

  it("G20: Rust external paths are packages even with namesake files; missing local candidates give nothing", () => {
    inRepo({ "src/a.rs": "use std::fmt;\nuse serde::Serialize;\nuse crate::nope::Z;\nuse self::nope::Z;\nuse super::nope::Z;\n", "src/std.rs": "pub struct fmt;\n" }, (dir) => {
      const g = graph(dir);
      assert.deepEqual(destinations(g, "src/a.rs"), ["package:serde::Serialize", "package:std::fmt"]);
      assert.deepEqual(g.nodes.filter((n) => n.kind === "package").map((n) => n.name), ["serde::Serialize", "std::fmt"]);
    });
  });

  it("G21: a Rust workspace import stays in its own src folder", () => {
    inRepo({ "crates/x/src/a.rs": "use crate::b::T;\n", "crates/x/src/b.rs": "pub struct T;\n", "crates/y/src/b.rs": "pub struct T;\n", "src/b.rs": "pub struct T;\n" }, (dir) => {
      assert.deepEqual(destinations(graph(dir), "crates/x/src/a.rs"), ["file:crates/x/src/b.rs"]);
    });
  });

  it("G22: Elixir links all module definitions at arbitrary paths, and external names stay packages", () => {
    inRepo({
      "lib/router.ex": "defmodule Router do\n  alias MyAppWeb.UserController\n  alias Ecto.Query\nend\n",
      "lib/my_app_web/controllers/user_controller.ex": "defmodule MyAppWeb.UserController do\nend\n",
      "lib/duplicate.ex": "defmodule MyAppWeb.UserController do\nend\n",
      "src/user.ts": "export namespace MyAppWeb { export const UserController = 1; }\n",
    }, (dir) => assert.deepEqual(destinations(graph(dir), "lib/router.ex"), ["file:lib/duplicate.ex", "file:lib/my_app_web/controllers/user_controller.ex", "package:Ecto.Query"]));
  });

  it("G23: Kotlin declared names, members, wildcard packages and external imports", () => {
    inRepo({
      "app/Caller.kt": "package app\nimport com.example.ui.UserCard\nimport com.example.theme.Colors.Primary\nimport com.example.theme.*\nimport kotlinx.coroutines.launch\nfun caller() = 1\n",
      "ui/Card.kt": "package com.example.ui\nfun UserCard() = 1\n",
      "theme/Colors.kt": "package com.example.theme\nobject Colors { val Primary = 1 }\n",
      "theme/Other.kt": "package com.example.theme\nobject Other\n",
      "theme/dark/Dark.kt": "package com.example.theme.dark\nobject Dark\n",
    }, (dir) => assert.deepEqual(destinations(graph(dir), "app/Caller.kt"), ["file:theme/Colors.kt", "file:theme/Colors.kt", "file:theme/Other.kt", "file:ui/Card.kt", "package:kotlinx.coroutines.launch"]));
  });

  it("G24 G50: Kotlin same-package uses have no line and support a transitive chain", () => {
    inRepo({
      "ui/Screen.kt": "package ui\nfun screen() = Box()\n",
      "ui/Box.kt": "package ui\nfun Box() = Dimens.Small + Missing.Value\n",
      "ui/Dimens.kt": "package ui\nobject Dimens { val Small = 1 }\n",
    }, (dir) => {
      const g = graph(dir);
      assert.deepEqual(imports(g, "ui/Box.kt"), [{ kind: "imports", from: "file:ui/Box.kt", to: "file:ui/Dimens.kt", specifier: "ui.Dimens", typeOnly: false, samePackageUse: true }]);
      assert.deepEqual(g.nodes.filter((n) => n.kind === "package"), []);
      ok(dir, ["path", "ui/Screen.kt", "ui/Dimens.kt"], pathText(["ui/Screen.kt", "ui/Box.kt", "ui/Dimens.kt"]));
      assert.deepEqual(rows(dir, "uses", "ui/Dimens.kt"), [[1, "ui/Box.kt"], [2, "ui/Screen.kt"]]);
    });
  });

  it("G50: one CLI path follows a type-only import followed by a Kotlin same-package use", () => {
    inRepo({
      "a.ts": 'import type { Box } from "./ui/Box.kt";\n',
      "ui/Box.kt": "package ui\nclass Box { val n = Dimens.Small }\n",
      "ui/Dimens.kt": "package ui\nobject Dimens { val Small = 1 }\n",
    }, (dir) => {
      ok(dir, ["path", "a.ts", "ui/Dimens.kt"], pathText(["a.ts", "ui/Box.kt", "ui/Dimens.kt"]));
      assert.deepEqual(rows(dir, "uses", "ui/Dimens.kt"), [[1, "ui/Box.kt"], [2, "a.ts"]]);
    });
  });

  it("G25: Zig bare and parent paths resolve locally, std externally", () => {
    inRepo({ "src/main.zig": 'const s = @import("store.zig");\nconst std = @import("std");\n', "src/store.zig": "pub const x = 1;\n", "src/sub/e.zig": 'const f = @import("../f.zig");\n', "src/f.zig": "pub const f = 1;\n" }, (dir) => {
      const g = graph(dir);
      assert.deepEqual(destinations(g, "src/main.zig"), ["file:src/store.zig", "package:std"]);
      assert.deepEqual(destinations(g, "src/sub/e.zig"), ["file:src/f.zig"]);
    });
  });

  it("G26: Swift files have no file import edges", () => {
    inRepo({ "Sources/A.swift": "import B\nfunc a() -> Int { b() }\n", "Sources/B.swift": "import A\nfunc b() -> Int { 1 }\n" }, (dir) => {
      assert.deepEqual(graph(dir).edges.filter((e) => e.kind === "imports" && e.to.startsWith("file:")), []);
    });
  });
});

describe("memod uses", () => {
  it("G27: self import gives neither an edge nor a dependent", () => {
    inRepo({ "src/a.ts": use("./a.ts") + value("a") }, (dir) => {
      assert.deepEqual(imports(graph(dir), "src/a.ts"), []);
      ok(dir, ["uses", "src/a.ts"], "no indexed file imports src/a.ts, directly or through other files\n");
    });
  });

  it("G29: a three-file cycle terminates and lists each other file at its shortest distance", () => {
    inRepo({ "a.ts": use("./b.ts"), "b.ts": use("./c.ts"), "c.ts": use("./a.ts") }, (dir) => {
      ok(dir, ["uses", "a.ts"], `2 files import a.ts: ${explanation}\ndistance  file\n1  c.ts\n2  b.ts\n`);
    });
  });

  it("G31 G33 G34: exact plural heading, row ordering and transitive distance", () => {
    inRepo({ ...CHAIN, "src/d.ts": use("./c.ts") + value("d") }, (dir) => {
      ok(dir, ["uses", "src/c.ts"], `3 files import src/c.ts: ${explanation}\ndistance  file\n1  src/b.ts\n1  src/d.ts\n2  src/a.ts\n`);
    });
  });

  it("G31: a single dependent uses the singular heading", () => {
    inRepo({ "a.ts": use("./b.ts"), "b.ts": value("b") }, (dir) => ok(dir, ["uses", "b.ts"], `1 file imports b.ts: ${explanation}\ndistance  file\n1  a.ts\n`));
  });

  it("G32: a direct and indirect dependency is listed once at distance one", () => {
    inRepo({ ...CHAIN, "src/a.ts": use("./b.ts") + use("./c.ts") + value("a") }, (dir) => assert.deepEqual(rows(dir, "uses", "src/c.ts"), [[1, "src/a.ts"], [1, "src/b.ts"]]));
  });

  it("G35: an indexed file with no dependents prints one line and succeeds", () => {
    inRepo(CHAIN, (dir) => ok(dir, ["uses", "src/a.ts"], "no indexed file imports src/a.ts, directly or through other files\n"));
  });

  it("G36: root spellings agree; a subfolder indexes and names only its own files", () => {
    inRepo({ ...CHAIN, "outside.ts": use("./src/c.ts") + value("outside") }, (dir) => {
      const expected = {
        status: 0, stderr: "",
        stdout: `3 files import src/c.ts: ${explanation}\ndistance  file\n1  outside.ts\n1  src/b.ts\n2  src/a.ts\n`,
      };
      assert.deepEqual(command(dir, "uses", "src/c.ts"), expected);
      for (const arg of ["./src/c.ts", path.join(dir, "src/c.ts")]) assert.deepEqual(command(dir, "uses", arg), expected);
      ok(path.join(dir, "src"), ["uses", "c.ts"], `2 files import c.ts: ${explanation}\ndistance  file\n1  b.ts\n2  a.ts\n`);
    });
  });

  it("G37 G38: both topic spellings use sorted zero-distance owners and nearest-owner distances", () => {
    inRepo({
      "src/b.ts": value("b", "x-graph-shared"),
      "src/a.ts": use("./b.ts") + value("a", "x-graph-shared"),
      "src/c.ts": use("./a.ts") + use("./b.ts") + value("c"),
      "src/d.ts": use("./c.ts") + value("d"),
    }, (dir) => {
      const stdout = `[[x-graph-shared]] is owned by src/a.ts, src/b.ts (distance 0); 2 more files import an owner: ${explanation}\ndistance  file\n0  src/a.ts\n0  src/b.ts\n1  src/c.ts\n2  src/d.ts\n`;
      for (const arg of ["x-graph-shared", "[[x-graph-shared]]"]) ok(dir, ["uses", arg], stdout);
    });
  });

  it("G37: one other dependent uses the singular topic heading", () => {
    inRepo({ "a.ts": value("a", "x-graph-shared"), "b.ts": use("./a.ts") + value("b") }, (dir) => {
      ok(dir, ["uses", "x-graph-shared"], `[[x-graph-shared]] is owned by a.ts (distance 0); 1 more file imports an owner: ${explanation}\ndistance  file\n0  a.ts\n1  b.ts\n`);
    });
  });

  it("G38: a file importing two owners at different distances uses the nearer one once", () => {
    inRepo({
      "a.ts": use("./b.ts") + value("a", "x-graph-shared"), "b.ts": value("b", "x-graph-shared"),
      "bridge.ts": use("./b.ts") + value("bridge"), "caller.ts": use("./bridge.ts") + use("./a.ts") + value("caller"),
    }, (dir) => assert.deepEqual(rows(dir, "uses", "x-graph-shared"), [[0, "a.ts"], [0, "b.ts"], [1, "bridge.ts"], [1, "caller.ts"]]));
  });

  it("G39 G40: header-only topics, absent topics, misspelt and unindexed files preserve the exact argument in errors", () => {
    inRepo({ "a.ts": "/**\n * module: [[x-header-only]]\n */\n" + value("a"), "data.json": "{}\n" }, (dir) => {
      for (const arg of ["x-header-only", "[[x-header-only]]", "x-missing", "./missing.ts", "data.json", "node:fs"]) error(dir, ["uses", arg], unknown(arg));
    });
  });

  it("G41: an indexed path wins over an owned topic with the same name", () => {
    inRepo({ "a.ts": value("a"), "b.ts": value("b", "a.ts"), "c.ts": use("./b.ts") + value("c") }, (dir) => {
      ok(dir, ["uses", "a.ts"], "no indexed file imports a.ts, directly or through other files\n");
    });
  });

  for (const args of [[], ["a.ts", "b.ts"]]) it(`G42: wrong uses arity (${args.length}) prints usage and exits two`, () => {
    inRepo(CHAIN, (dir) => {
      const r = command(dir, "uses", ...args);
      assert.equal(r.status, 2);
      assert.match(r.stdout + r.stderr, /usage:/i);
      assert.match(r.stdout + r.stderr, /memod uses/);
    });
  });
});

describe("memod path", () => {
  it("G30: a two-file cycle supports paths in both directions", () => {
    inRepo({ "a.ts": use("./b.ts"), "b.ts": use("./a.ts") }, (dir) => {
      ok(dir, ["path", "a.ts", "b.ts"], pathText(["a.ts", "b.ts"]));
      ok(dir, ["path", "b.ts", "a.ts"], pathText(["b.ts", "a.ts"]));
    });
  });

  it("G43: exact multi-hop and singular-step output", () => {
    inRepo(CHAIN, (dir) => {
      ok(dir, ["path", "src/a.ts", "src/c.ts"], pathText(["src/a.ts", "src/b.ts", "src/c.ts"]));
      ok(dir, ["path", "src/a.ts", "src/b.ts"], pathText(["src/a.ts", "src/b.ts"]));
    });
  });

  it("G44: a direct edge beats a longer chain", () => {
    inRepo({ ...CHAIN, "src/a.ts": use("./b.ts") + use("./c.ts") }, (dir) => ok(dir, ["path", "src/a.ts", "src/c.ts"], pathText(["src/a.ts", "src/c.ts"])));
  });

  it("G46: reversed imports fail with the exact directional hint", () => {
    inRepo(CHAIN, (dir) => error(dir, ["path", "src/c.ts", "src/a.ts"], "src/c.ts does not import src/a.ts, directly or through other files; src/a.ts imports src/c.ts: run memod path src/a.ts src/c.ts"));
  });

  it("G47: disconnected files fail with no stdout and no reverse hint", () => {
    inRepo({ "a.ts": value("a"), "b.ts": value("b") }, (dir) => error(dir, ["path", "a.ts", "b.ts"], "a.ts does not import b.ts, directly or through other files"));
  });

  it("G48: a path to the same indexed file has zero steps and one row", () => {
    inRepo(CHAIN, (dir) => ok(dir, ["path", "src/a.ts", "src/a.ts"], pathText(["src/a.ts"])));
  });

  it("G49: either or both unknown ends and topic ends are rejected exactly", () => {
    inRepo(CHAIN, (dir) => {
      error(dir, ["path", "absent.ts", "src/a.ts"], "no indexed file is named absent.ts");
      error(dir, ["path", "src/a.ts", "absent.ts"], "no indexed file is named absent.ts");
      error(dir, ["path", "absent.ts", "other.ts"], "no indexed file is named absent.ts or other.ts");
      error(dir, ["path", "src/a.ts", "x-graph-a"], "no indexed file is named x-graph-a");
      error(dir, ["path", "[[x-graph-a]]", "src/a.ts"], "no indexed file is named [[x-graph-a]]");
    });
  });

  for (const args of [[], ["a.ts"], ["a.ts", "b.ts", "c.ts"]]) it(`G51: wrong path arity (${args.length}) prints usage and exits two`, () => {
    inRepo(CHAIN, (dir) => {
      const r = command(dir, "path", ...args);
      assert.equal(r.status, 2);
      assert.match(r.stdout + r.stderr, /usage:/i);
      assert.match(r.stdout + r.stderr, /memod path/);
    });
  });
});

describe("graph indexing and regression contracts", () => {
  it("G52: untracked files have nodes and edges and participate in both walks", () => {
    inRepo({ "b.ts": value("b") }, (dir) => {
      write(dir, { "a.ts": use("./b.ts") + value("a") });
      assert.ok(graph(dir).nodes.some((n) => n.id === "file:a.ts"));
      assert.deepEqual(destinations(graph(dir), "a.ts"), ["file:b.ts"]);
      assert.deepEqual(rows(dir, "uses", "b.ts"), [[1, "a.ts"]]);
      ok(dir, ["path", "a.ts", "b.ts"], pathText(["a.ts", "b.ts"]));
    });
  });

  it("G16 G53: ignored files and unindexed JSON give no nodes, edges or packages", () => {
    inRepo({ ".gitignore": "ignored.ts\n", "a.ts": use("./ignored.ts") + use("./data.json") + value("a"), "data.json": "{}\n" }, (dir) => {
      write(dir, { "ignored.ts": value("ignored") });
      assert.deepEqual(graph(dir).nodes.filter((n) => n.kind !== "topic").map((n) => n.id), ["file:a.ts", "symbol:a.ts#a"]);
      assert.deepEqual(imports(graph(dir), "a.ts"), []);
      error(dir, ["uses", "ignored.ts"], unknown("ignored.ts"));
    });
  });

  for (const tracked of [true, false]) it(`G3 G16 G54: ${tracked ? "tracked" : "untracked"} copied apps are excluded from graphs and traversal`, () => {
    const copied = { "apps/copy/package.json": '{"memod":{"copyOf":"../original"}}\n', "apps/copy/a.ts": value("copied") };
    inRepo({ "a.ts": use("./apps/copy/a.ts") + value("a"), ...(tracked ? copied : {}) }, (dir) => {
      if (!tracked) write(dir, copied);
      const g = graph(dir);
      assert.deepEqual(g.nodes.filter((n) => n.kind !== "topic").map((n) => n.id), ["file:a.ts", "symbol:a.ts#a"]);
      assert.deepEqual(imports(g, "a.ts"), []);
      error(dir, ["uses", "apps/copy/a.ts"], unknown("apps/copy/a.ts"));
    });
  });

  it("G55: a tracked file absent from the worktree has no node or import edge", () => {
    inRepo(CHAIN, (dir) => {
      // Move the tracked file out of the worktree, preserving its content.
      const saved = fs.mkdtempSync(path.join(os.tmpdir(), "memod-graph-saved-"));
      fs.renameSync(path.join(dir, "src/b.ts"), path.join(saved, "b.ts"));
      assert.equal(graph(dir).nodes.some((n) => n.id === "file:src/b.ts"), false);
      assert.deepEqual(imports(graph(dir), "src/a.ts"), []);
    });
  });

  it("G56: a parse failure keeps its file node and exactly the imports its reader returned", () => {
    const source = 'import "./b.ts";\nexport function (\n';
    const read = extractRecords("a.ts", source);
    assert.ok(read.problems.some((p) => p.rule === "parse-error"));
    inRepo({ "a.ts": source, "b.ts": value("b") }, (dir) => {
      const g = graph(dir);
      assert.ok(g.nodes.some((n) => n.id === "file:a.ts"));
      assert.deepEqual(imports(g, "a.ts"), read.file.imports.map((i) => ({ kind: "imports", from: "file:a.ts", to: "file:b.ts", ...i })));
    });
  });

  it("G57: view bytes match pre-graph commit 5637517 for every promised import category", () => {
    inRepo(VIEW_FILES, (dir) => {
      const before = fs.readFileSync(path.join(import.meta.dirname, "graph-view-before.json"), "utf8");
      ok(dir, ["view", "Graph regression", "graph-regression.json"], before);
      const candidate = JSON.parse(before);
      const ids = new Map(candidate.components.map((c: { id: string; label: string }) => [c.id, c.label]));
      assert.equal(candidate.connections.some((e: { from: string; to: string }) => ids.get(e.from) === "Box.kt" && ids.get(e.to) === "Dimens.kt"), false);
    });
  });

  for (const [name, files, linked] of [
    ["value", { "a.ts": use("./b.ts") + value("a", "x-graph-shared"), "b.ts": value("b", "x-graph-shared") }, true],
    ["type-only", { "a.ts": 'import type { B } from "./b.ts";\n' + value("a", "x-graph-shared"), "b.ts": owner("x-graph-shared") + "export interface B {}\n" }, true],
    ["Kotlin implicit", { "ui/A.kt": 'package ui\n/**\n * owns: [[x-graph-shared]]\n */\nfun A() = B()\n', "ui/B.kt": 'package ui\n/**\n * owns: [[x-graph-shared]]\n */\nfun B() = 1\n' }, true],
    ["unlinked", { "a.ts": value("a", "x-graph-shared"), "b.ts": value("b", "x-graph-shared") }, false],
  ] as const) it(`G59: duplicate-owner findings agree with the graph (${name})`, () => {
    inRepo(files, (dir) => {
      const g = graph(dir);
      assert.equal(g.edges.some((e) => e.kind === "imports" && e.to.startsWith("file:")), linked);
      const r = command(dir, "lint");
      assert.ok(r.status === 0 || r.status === 1, r.stderr);
      const duplicates = findings(r.stdout).filter((f) => f.rule === "duplicate-owner");
      assert.deepEqual(duplicates.map((f) => f.file).sort(), linked ? [] : ["a.ts", "b.ts"]);
    });
  });

  it("G60: graph, uses and path append no event, with or without an existing log", () => {
    inRepo(CHAIN, (dir) => {
      const commands = [["graph"], ["uses", "src/c.ts"], ["path", "src/a.ts", "src/c.ts"], ["uses", "absent"], ["path", "src/c.ts", "src/a.ts"]];
      for (const args of commands) {
        command(dir, ...args);
        assert.equal(fs.existsSync(eventLogPath(dir)), false, args.join(" "));
      }
      const lint = command(dir, "lint");
      assert.equal(lint.status, 0, lint.stdout + lint.stderr);
      const before = fs.readFileSync(eventLogPath(dir), "utf8");
      assert.equal(before.trim().split("\n").length, 1);
      for (const args of commands) {
        command(dir, ...args);
        assert.equal(fs.readFileSync(eventLogPath(dir), "utf8"), before, args.join(" "));
      }
    });
  });
});
