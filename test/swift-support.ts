import { extractRecords } from "../src/extract.pure.ts";
import { extractSwiftRecords } from "../src/extract-swift.pure.ts";
import { lint } from "../src/lint.pure.ts";
import type { Finding, Index } from "../src/types.ts";

/** Fixtures and helpers shared by the swift-*.test.ts and extract-swift-*.test.ts files. */
export const FILE = "Sources/App/Widgets.swift";
export const read = (source: string) => extractSwiftRecords(FILE, source);
export const names = (source: string) => read(source).symbols.filter((s) => !s.member).map((s) => s.symbol);
export const tagsOf = (source: string, symbol: string) => read(source).symbols.find((s) => s.symbol === symbol)?.tags;
export const hashOf = (source: string, symbol: string) => read(source).symbols.find((s) => s.symbol === symbol)?.codeHash;

/** The Index of `files` (path to text), read by the Swift reader for `.swift` and by the TypeScript reader otherwise. */
export function indexOf(files: Record<string, string>): Index {
  const parts = Object.entries(files).map(([f, t]) => (f.endsWith(".swift") ? extractSwiftRecords(f, t) : extractRecords(f, t)));
  return { files: parts.map((p) => p.file), symbols: parts.flatMap((p) => p.symbols.filter((s) => !s.member)), members: parts.flatMap((p) => p.symbols.filter((s) => s.member)), problems: parts.flatMap((p) => p.problems) };
}

/** Lints `files` with no checks and no changed premises; `changed` defaults to every file. */
export function lintFiles(files: Record<string, string>, changed: readonly string[] = Object.keys(files)): readonly Finding[] {
  return lint({ index: indexOf(files), changedPremises: new Set(), changedFiles: new Set(changed), checks: {} });
}
