/**
 * module: [[memod-extract-rust]]
 * boundary: pure
 * imports: ./types.ts, ./extract.pure.ts, ./line-reader.pure.ts, ./rust-names.pure.ts
 * decided: a line reader over Rust source over a Rust grammar package because memod needs only items, doc comments, `use` paths and the names code uses, and a parser would add a native or WASM build (adr-0005)
 */
import type { Extracted } from "./extract.pure.ts";
import { type Language, lineOf, readLines, scanBraces } from "./line-reader.pure.ts";
import { scanRust } from "./rust-names.pure.ts";
import type { FileRecord } from "./types.ts";

const RAW_STRING = /(?:b|c)?r(#*)"/y;
/** Every index where `literalEnd` can find a literal: a quote, or a raw string's `r`, `br` or `cr` after a non-word character. */
const LITERAL_START = /["']|(?<![A-Za-z0-9_])[bc]?r#*"/;

/** The end of the string or char literal that starts at `at`. A lifetime such as `'a` is not a literal. */
function literalEnd(source: string, at: number): number | undefined {
  const c = source[at];
  if (c === '"') {
    let k = at + 1;
    while (k < source.length && source[k] !== '"') k += source[k] === "\\" ? 2 : 1;
    return k + 1;
  }
  if (c === "'") {
    if (source[at + 1] === "\\") {
      let k = at + 1;
      while (k < source.length && source[k] !== "'" && source[k] !== "\n") k += source[k] === "\\" ? 2 : 1;
      return source[k] === "'" ? k + 1 : undefined;
    }
    const wide = (source.codePointAt(at + 1) ?? 0) > 0xffff ? 1 : 0;
    return source[at + 2 + wide] === "'" && source[at + 1] !== "'" ? at + 3 + wide : undefined;
  }
  if ((c === "r" || c === "b" || c === "c") && !/[A-Za-z0-9_]/.test(source[at - 1] ?? "")) {
    RAW_STRING.lastIndex = at;
    const m = RAW_STRING.exec(source);
    if (m === null) return undefined;
    const close = source.indexOf(`"${m[1]}`, at + m[0].length);
    return close < 0 ? source.length : close + 1 + m[1]!.length;
  }
  return undefined;
}

const ITEM =
  /^(pub(?:\s*\([^)]*\))?\s+)?(?:(?:default|async|unsafe|const|extern)\s+)*(fn|struct|enum|union|trait|type|const|static)\s+(?:mut\s+)?([A-Za-z_][A-Za-z0-9_]*)/;
const MACRO = /^macro_rules!\s*([A-Za-z_][A-Za-z0-9_]*)/;
const TYPES = new Set(["struct", "enum", "union", "trait", "type"]);

const RUST: Language = {
  header: "//!",
  beforeHeader: (line) => line.startsWith("#!["),
  isAttribute: (line) => /^#\[.*\]$/.test(line),
  attributeSpan: { opens: (line) => line.startsWith("#["), closes: (line) => line.endsWith("]") },
  declare: (line, attributes) => {
    const macro = MACRO.exec(line);
    if (macro !== null) return { symbol: macro[1]!, exported: attributes.some((a) => /^#\[\s*macro_export\b/.test(a)), typeOnly: false };
    const m = ITEM.exec(line);
    if (m === null || m[3] === "_") return undefined;
    return { symbol: m[3]!, exported: m[1] !== undefined, typeOnly: TYPES.has(m[2]!) };
  },
  endsAtLineEnd: false,
};

/** The paths of one `use` tree: groups expand, `as x` and a final `*` are dropped, `self` names the prefix. */
function usePaths(tree: string): string[] {
  const text = tree.replace(/\s+/g, " ").trim();
  const open = text.indexOf("{");
  if (open < 0) {
    const path = text.replace(/ as .*$/, "").replace(/(^|::)\*$/, "").replace(/::self$/, "").replace(/^::/, "").trim();
    return path === "" || path === "self" ? [] : [path];
  }
  const parts: string[] = [];
  let depth = 0;
  let from = open + 1;
  for (let i = open + 1; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}" && depth-- === 0) {
      parts.push(text.slice(from, i));
      break;
    } else if (text[i] === "," && depth === 0) {
      parts.push(text.slice(from, i));
      from = i + 1;
    }
  }
  const prefix = text.slice(0, open);
  return parts.filter((p) => p.trim() !== "").flatMap((p) => usePaths(p.trim() === "self" ? prefix.replace(/::$/, "") : prefix + p.trim()));
}

/**
 * owns: [[memod-extract-rust]]
 * pre: `source` is the full text of the Rust file at `file`.
 * post: one SymbolRecord per top-level `fn`, `const`, `static`, `struct`, `enum`, `union`, `trait`, `type` and `macro_rules!`; `pub` in any form makes it exported; `struct`, `enum`, `union`, `trait` and `type` carry `typeOnly`.
 * post: the file header is the leading run of `//!` lines when it holds a `module:` tag.
 * post: one import per path of each `use`, at any depth, with groups expanded; `mod x;` is the import `self::x`.
 * post: after the top-level records, one member record (`member: true`) per item that `scanRust` names in an `impl`, a trait or an inline `mod`; top-level records are what they were without members.
 * post: `file.names` holds the items, `use` entries and references of the file, for the code graph.
 * post: a malformed tag becomes a malformed-tag Finding at its file line; extraction never throws on bad input.
 */
export function extractRustRecords(file: string, source: string): Extracted {
  const scanned = scanBraces(source, literalEnd, LITERAL_START);
  const imports: FileRecord["imports"][number][] = [];
  for (const m of scanned.code.matchAll(/(?<![A-Za-z0-9_#])use\s+([^;]+);/g))
    for (const specifier of usePaths(m[1]!)) imports.push({ specifier, line: lineOf(source, m.index), typeOnly: false });
  for (const m of scanned.code.matchAll(/(?<![A-Za-z0-9_#])mod\s+([A-Za-z_][A-Za-z0-9_]*)\s*;/g))
    imports.push({ specifier: `self::${m[1]}`, line: lineOf(source, m.index), typeOnly: false });
  imports.sort((a, b) => a.line - b.line);
  const scan = scanRust(scanned);
  const read = readLines(file, source, scanned, RUST, imports, scan.members);
  const recorded = new Set(read.symbols.flatMap((s) => (s.member === true ? [] : [s.symbol])));
  return { ...read, file: { ...read.file, names: scan.names(recorded) } };
}
