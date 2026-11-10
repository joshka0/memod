import { extractKotlinRecords } from "../src/extract-kotlin.pure.ts";

/** Fixtures and helpers shared by the extract-kotlin-*.test.ts files. */
export const FILE = "app/src/main/kotlin/com/acme/shop/Cart.kt";
export const read = (source: string) => extractKotlinRecords(FILE, source);
export const names = (source: string) => read(source).symbols.map((s) => s.symbol);
export const symbolOf = (source: string, symbol: string) => read(source).symbols.find((s) => s.symbol === symbol);
export const tagsOf = (source: string, symbol: string) => symbolOf(source, symbol)?.tags;
export const hashOf = (source: string, symbol: string) => symbolOf(source, symbol)?.codeHash;

/** The text of `decl` with its one occurrence of `from` replaced by `to`; fails when `from` is not unique. */
export function swap(text: string, from: string, to: string): string {
  if (text.split(from).length - 1 !== 1) throw new Error(`${JSON.stringify(from)} must occur once in ${JSON.stringify(text)}`);
  return text.replace(from, to);
}
