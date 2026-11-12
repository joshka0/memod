import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import type { Graph, ImportsEdge } from "../src/graph.pure.ts";
import { makeRepo } from "./support.ts";

export const owner = (topic: string) => `/**\n * owns: [[${topic}]]\n */\n`;
export const value = (name: string, topic = `x-graph-${name}`) => `${owner(topic)}export function ${name}() {}\n`;
export const use = (target: string) => `import "${target}";\n`;

/** Preserve scratch repos: the operator's policy forbids permanent deletion. */
export function inRepo(files: Record<string, string>, check: (dir: string) => void): void {
  const repo = makeRepo(files);
  check(repo.dir);
}

/** A broken cycle must fail a test instead of leaving the test runner hanging. */
export function command(dir: string, ...args: string[]) {
  const r = spawnSync(process.execPath, [path.resolve(import.meta.dirname, "../src/main.ts"), ...args], {
    cwd: dir, encoding: "utf8", timeout: 15_000,
  });
  assert.ifError(r.error);
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

export function graph(dir: string): Graph {
  const r = command(dir, "graph");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, "");
  return JSON.parse(r.stdout) as Graph;
}

export function imports(g: Graph, from: string): ImportsEdge[] {
  return g.edges.filter((e): e is ImportsEdge => e.kind === "imports" && e.from === `file:${from}`);
}

export function destinations(g: Graph, from: string): string[] {
  return imports(g, from).map((e) => e.to).sort();
}

export function ok(dir: string, args: string[], stdout: string): void {
  assert.deepEqual(command(dir, ...args), { status: 0, stdout, stderr: "" });
}

export function error(dir: string, args: string[], message: string): void {
  assert.deepEqual(command(dir, ...args), { status: 1, stdout: "", stderr: `memod: ${message}\n` });
}

export function rows(dir: string, ...args: string[]): [number, string][] {
  const r = command(dir, ...args);
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.split("\n").filter((s) => /^\d+  /.test(s)).map((s) => {
    const [, distance, file] = /^(\d+)  (.+)$/.exec(s)!;
    return [Number(distance), file!];
  });
}

// G57: every import category named in the regression contract, plus a self-import
// and Kotlin's implicit same-package use. The golden was produced by 5637517,
// the parent of the graph implementation commit, never by the code under test.
export const VIEW_FILES: Record<string, string> = {
  "src/a.ts": use("./b.ts") + 'import type { T } from "./types.ts";\n' + use("node:fs") + use("./a.ts") + value("a"),
  "src/b.ts": value("b"),
  "src/types.ts": "export interface T { n: number }\n",
  "src/sub/r.rs": "use crate::c::Thing;\npub fn r() {}\n",
  "src/c.rs": "pub struct Thing;\n",
  "src/lib.rs": "pub mod c;\n",
  "lib/router.ex": "defmodule Router do\n  alias MyApp.User\n  def run(), do: :ok\nend\n",
  "lib/nested/user.ex": "defmodule MyApp.User do\n  def get(), do: :ok\nend\n",
  "ui/Box.kt": "package ui\nimport theme.Colors\nfun box() = Dimens.Small + Colors.Primary\n",
  "ui/Dimens.kt": "package ui\nobject Dimens { val Small = 1 }\n",
  "theme/Colors.kt": "package theme\nobject Colors { val Primary = 1 }\n",
  "src/main.zig": 'const s = @import("store.zig");\nconst std = @import("std");\n',
  "src/store.zig": "pub const n = 1;\n",
};
