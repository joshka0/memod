import { extractElixirRecords } from "../src/extract-elixir.pure.ts";
import { extractKotlinRecords } from "../src/extract-kotlin.pure.ts";
import { extractRustRecords } from "../src/extract-rust.pure.ts";
import { extractSwiftRecords } from "../src/extract-swift.pure.ts";
import { extractRecords } from "../src/extract.pure.ts";
import { lint } from "../src/lint.pure.ts";
import type { Finding, Index } from "../src/types.ts";

/** Fixtures and helpers shared by the kotlin-imports, kotlin-lint and kotlin-hooks tests (K24 to K40). */
export { lines, postEdit, preCommit } from "./elixir-lint-support.ts";

export const FILE = "app/src/main/kotlin/com/example/ui/Report.kt";

/** Kotlin source from lines. */
export const kt = (...l: string[]) => `${l.join("\n")}\n`;

export const read = (source: string, file = FILE) => extractKotlinRecords(file, source);

/** Each import as [specifier, line], in line order. */
export const importsOf = (source: string, file = FILE): [string, number][] =>
  read(source, file).file.imports.map((i): [string, number] => [i.specifier, i.line]);

export const modulesOf = (source: string, file = FILE) => [...(read(source, file).file.modules ?? [])].sort();

/** The Index of `files` (path to text): each extension goes through its own reader. */
export function indexOf(files: Record<string, string>): Index {
  const readers: Record<string, (f: string, t: string) => ReturnType<typeof extractRecords>> = {
    kt: extractKotlinRecords,
    ex: extractElixirRecords,
    rs: extractRustRecords,
    swift: extractSwiftRecords,
  };
  const parts = Object.entries(files).map(([f, t]) => (readers[f.slice(f.lastIndexOf(".") + 1)] ?? extractRecords)(f, t));
  return { files: parts.map((p) => p.file), symbols: parts.flatMap((p) => p.symbols.filter((s) => !s.member)), members: parts.flatMap((p) => p.symbols.filter((s) => s.member)), problems: parts.flatMap((p) => p.problems) };
}

/** Lints `files` with no checks and no changed premises; `changed` defaults to every file. */
export function lintFiles(files: Record<string, string>, changed: readonly string[] = Object.keys(files)): readonly Finding[] {
  return lint({ index: indexOf(files), changedPremises: new Set(), changedFiles: new Set(changed), checks: {} });
}

/** A file whose doc comment holds a malformed owns tag at line 4. */
export const BROKEN = kt("package com.example.broken", "", "/**", " * owns: not-a-topic", " */", "fun renderBroken() = Unit");
/** A file whose doc comment holds a valid owns tag. */
export const CLEAN = kt("package com.example.clean", "", "/**", " * owns: [[zz-hooktest-kotlin-clean]]", " */", "fun renderClean() = Unit");

/** A file with one owner of `topic` in `pkg`, declaring the public `object` or `fun` named `name`. */
export const owner = (pkg: string, topic: string, decl: string, body = "") => kt(`package ${pkg}`, "", "/**", ` * owns: [[${topic}]]`, " */", decl, body);
