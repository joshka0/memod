/**
 * module: [[memod-extract-swift]]
 * boundary: pure
 * imports: ./types.ts, ./extract.pure.ts, ./line-reader.pure.ts, ./swift-names.pure.ts
 * decided: a line reader over Swift source over SwiftSyntax because memod needs only declarations, doc comments, imports and the names code uses, and SwiftSyntax does not run in Node (adr-0005)
 */
import type { Extracted } from "./extract.pure.ts";
import { type Language, lineOf, readLines, scanBraces } from "./line-reader.pure.ts";
import { scanSwift } from "./swift-names.pure.ts";
import type { FileRecord } from "./types.ts";

const QUOTE = /(#*)("""|")/y;
/** Every index where `literalEnd` can find a literal: a quote, or the `#` of a raw string. */
const LITERAL_START = /["#]/;

/** The end of the interpolation whose `(` is at `open`; a string inside it is skipped as a whole. */
function interpolationEnd(source: string, open: number): number {
  let round = 0;
  for (let k = open; k < source.length; k++) {
    const inner = literalEnd(source, k);
    if (inner !== undefined) k = inner - 1;
    else if (source[k] === "(") round++;
    else if (source[k] === ")" && --round === 0) return k + 1;
    else if (source[k] === "\n" && round === 0) return k;
  }
  return source.length;
}

/**
 * The end of the string literal that starts at `at`: plain, multi-line (`"""`) or raw (`#"..."#`).
 * An interpolation `\(...)` can hold strings of its own, so a quote in it does not end the literal.
 */
function literalEnd(source: string, at: number): number | undefined {
  const c = source[at];
  if (c !== '"' && c !== "#") return undefined;
  QUOTE.lastIndex = at;
  const m = QUOTE.exec(source);
  if (m === null) return undefined;
  const [open, hashes, quote] = [m[0], m[1]!, m[2]!];
  const close = quote + hashes;
  const escape = `\\${hashes}`;
  let k = at + open.length;
  while (k < source.length) {
    if (source.startsWith(close, k)) return k + close.length;
    if (quote === '"' && source[k] === "\n") return k; // a one-line string ends at its line end at the latest
    if (source.startsWith(`${escape}(`, k)) k = interpolationEnd(source, k + escape.length);
    else k += source.startsWith(escape, k) ? escape.length + 1 : 1;
  }
  return source.length;
}

const ATTRIBUTE = String.raw`@[A-Za-z_][A-Za-z0-9_.]*(?:\([^)]*\))?`;
const MODIFIER = String.raw`(?:public|open|internal|fileprivate|private|package|final|indirect|nonisolated|distributed|static|lazy|weak|unowned|dynamic|override|mutating|consuming|borrowing)(?:\([a-z]+\))?`;
const DECLARATION = new RegExp(
  String.raw`^(?:${ATTRIBUTE}\s+)*((?:${MODIFIER}\s+)*)(func|let|var|class|struct|enum|actor|protocol|typealias)\s+(\x60[^\x60\n]+\x60|[A-Za-z_][A-Za-z0-9_]*)`,
);
const ATTRIBUTE_LINE = new RegExp(String.raw`^(?:${ATTRIBUTE}\s*)+$`);

const SWIFT: Language = {
  header: "///",
  beforeHeader: () => false,
  isAttribute: (line) => ATTRIBUTE_LINE.test(line),
  declare: (line) => {
    const m = DECLARATION.exec(line);
    if (m === null) return undefined;
    const hidden = m[1]!.split(/\s+/).some((w) => w === "private" || w === "fileprivate");
    return { symbol: m[3]!.replaceAll("`", ""), exported: !hidden, typeOnly: m[2] === "protocol" || m[2] === "typealias" };
  },
  endsAtLineEnd: true,
};

/**
 * owns: [[memod-extract-swift]]
 * pre: `source` is the full text of the Swift file at `file`.
 * post: one SymbolRecord per top-level `func`, `let`, `var`, `class`, `struct`, `enum`, `actor`, `protocol` and `typealias`; it is exported unless `private` or `fileprivate`; `protocol` and `typealias` carry `typeOnly`.
 * decided: a declaration with no access modifier is exported because Swift's default is module-wide, and other files of the module can copy it or call it
 * post: the file header is the first run of `///` lines when it holds a `module:` tag.
 * post: one import per `import` line, named by its module; Swift imports never link two files.
 * post: after the top-level records, one member record (`member: true`) per declaration that `scanSwift` names in a type, an `extension` or a protocol; top-level records are what they were without members.
 * post: `file.names` holds the declarations and references of the file, for the code graph.
 * post: a malformed tag becomes a malformed-tag Finding at its file line; extraction never throws on bad input.
 */
export function extractSwiftRecords(file: string, source: string): Extracted {
  const scanned = scanBraces(source, literalEnd, LITERAL_START);
  const imports: FileRecord["imports"][number][] = [];
  for (const m of scanned.code.matchAll(/^[ \t]*(?:(?:@[A-Za-z_]\w*|public|package|internal|fileprivate|private)[ \t]+)*import[ \t]+(?:(?:typealias|struct|class|enum|protocol|let|var|func)[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)/gm))
    imports.push({ specifier: m[1]!, line: lineOf(source, m.index + m[0].length), typeOnly: false });
  const scan = scanSwift(scanned);
  const read = readLines(file, source, scanned, SWIFT, imports, scan.members);
  const recorded = new Set(read.symbols.flatMap((s) => (s.member === true ? [] : [s.symbol])));
  return { ...read, file: { ...read.file, names: scan.names(recorded) } };
}
