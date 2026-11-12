import { extractRustRecords } from "../src/extract-rust.pure.ts";

/** Helpers shared by the rust-*.test.ts and extract-rust-*.test.ts files. */
export const FILE = "src/widgets.rs";
export const read = (source: string, file = FILE) => extractRustRecords(file, source);
export const names = (source: string) => read(source).symbols.filter((s) => !s.member).map((s) => s.symbol);
export const find = (source: string, symbol: string) => read(source).symbols.find((s) => s.symbol === symbol);
export const tagsOf = (source: string, symbol: string) => find(source, symbol)?.tags;
export const hashOf = (source: string, symbol: string) => find(source, symbol)?.codeHash;
export const importsOf = (source: string) => read(source).file.imports.map((i) => i.specifier);
export const lines = (...l: string[]) => `${l.join("\n")}\n`;
