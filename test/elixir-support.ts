import { extractElixirRecords } from "../src/extract-elixir.pure.ts";

/** Fixtures and helpers shared by the extract-elixir-*.test.ts files. */
export const FILE = "lib/my_app/ledger.ex";
export const read = (source: string, file = FILE) => extractElixirRecords(file, source);
export const lines = (...l: string[]) => `${l.join("\n")}\n`;
export const names = (source: string) => read(source).symbols.map((s) => s.symbol);
export const find = (source: string, symbol: string) => read(source).symbols.find((s) => s.symbol === symbol);
export const tagsOf = (source: string, symbol: string) => find(source, symbol)?.tags;
export const hashOf = (source: string, symbol: string) => find(source, symbol)?.codeHash;
export const OWNS = [{ kind: "owns", topic: "x-ledger-balance" }];

/** The 1-based line of the first source line that contains `text`. */
export function lineOf(source: string, text: string): number {
  const i = source.split("\n").findIndex((l) => l.includes(text));
  if (i < 0) throw new Error(`fixture has no line with ${JSON.stringify(text)}`);
  return i + 1;
}

/** Replaces the one occurrence of `from` in `text`; fails when it is not unique. */
export function swap(text: string, from: string, to: string): string {
  if (text.split(from).length - 1 !== 1) throw new Error(`${JSON.stringify(from)} must occur once`);
  return text.replace(from, to);
}

/** A module whose function `run` holds `body` (each line indented), followed by `marker`. */
export const inRun = (...body: string[]) =>
  lines("defmodule MyApp.Report do", "  def run(range) do", ...body.map((l) => `    ${l}`), "  end", "", "  def marker, do: :ok", "end");

/** `body` must leave `run` and the module intact: both functions are found and `marker` keeps its line. */
export function runAndMarker(body: string[]): { names: string[]; markerLine: number; expectedLine: number } {
  const source = inRun(...body);
  const r = read(source);
  return { names: r.symbols.map((s) => s.symbol), markerLine: r.symbols.find((s) => s.symbol === "marker")?.line ?? -1, expectedLine: lineOf(source, "def marker") };
}
