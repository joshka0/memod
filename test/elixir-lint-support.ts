import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { extractElixirRecords } from "../src/extract-elixir.pure.ts";
import { extractRecords } from "../src/extract.pure.ts";
import { lint } from "../src/lint.pure.ts";
import type { Finding, Index } from "../src/types.ts";

/** Fixtures and helpers shared by the elixir-imports, elixir-lint and elixir-hooks tests (E30 to E44). */
export const MAIN = path.resolve(import.meta.dirname, "../src/main.ts");
export const FILE = "lib/my_app/report.ex";

export const lines = (...l: string[]) => `${l.join("\n")}\n`;
export const read = (source: string, file = FILE) => extractElixirRecords(file, source);

/** Each import as [specifier, line], in line order. */
export const importsOf = (source: string, file = FILE): [string, number][] =>
  read(source, file)
    .file.imports.map((i): [string, number] => [i.specifier, i.line])
    .sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]));

export const modulesOf = (source: string, file = FILE) => [...(read(source, file).file.modules ?? [])].sort();

/** A module `MyApp.Report` whose body starts on line 2. */
export const wrap = (...body: string[]) => lines("defmodule MyApp.Report do", ...body.map((l) => `  ${l}`), "end");

/** The Index of `files` (path to text): `.ex` through the Elixir reader, anything else through the TypeScript reader. */
export function indexOf(files: Record<string, string>): Index {
  const parts = Object.entries(files).map(([f, t]) => (f.endsWith(".ex") ? extractElixirRecords(f, t) : extractRecords(f, t)));
  return { files: parts.map((p) => p.file), symbols: parts.flatMap((p) => p.symbols.filter((s) => !s.member)), members: parts.flatMap((p) => p.symbols.filter((s) => s.member)), problems: parts.flatMap((p) => p.problems) };
}

/** Lints `files` with no checks and no changed premises; `changed` defaults to every file. */
export function lintFiles(files: Record<string, string>, changed: readonly string[] = Object.keys(files)): readonly Finding[] {
  return lint({ index: indexOf(files), changedPremises: new Set(), changedFiles: new Set(changed), checks: {} });
}

/** A module whose `@doc` carries a malformed owns tag at line 3. */
export const BROKEN = lines("defmodule MyApp.Broken do", '  @doc """', "  owns: not-a-topic", '  """', "  def f, do: :ok", "end");
/** A module whose `@doc` carries a valid owns tag at line 3. */
export const CLEAN = lines("defmodule MyApp.Clean do", '  @doc """', "  owns: [[zz-hooktest-elixir-clean]]", '  """', "  def f, do: :ok", "end");

export interface Ran {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export const preCommit = (dir: string): Ran => spawnSync("node", [MAIN, "hook", "pre-commit"], { cwd: dir, encoding: "utf8" });

/** Runs the Claude edit hook for `rel` in `project`, after writing `text` there; removes the file again. */
export function postEdit(project: string, rel: string, text: string): Ran {
  const file = path.join(project, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  try {
    return spawnSync("node", [MAIN, "hook", "claude"], {
      input: JSON.stringify({ tool_input: { file_path: file } }),
      encoding: "utf8",
      env: { ...process.env, CLAUDE_PROJECT_DIR: project },
      cwd: os.tmpdir(),
    });
  } finally {
    fs.rmSync(file, { force: true });
  }
}
