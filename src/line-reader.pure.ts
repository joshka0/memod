/**
 * module: [[memod-line-reader]]
 * boundary: pure
 * imports: node:crypto, ./types.ts, ./tags.pure.ts, ./extract.pure.ts
 * decided: Rust and Swift share one line reader because both write docs as `///` lines, nest by braces, and need the same header, tag and hash steps
 */
import { createHash } from "node:crypto";
import type { Extracted } from "./extract.pure.ts";
import { parseTags } from "./tags.pure.ts";
import type { FileRecord, Finding, SymbolRecord, Tag, TopicSlug } from "./types.ts";

/** The source with literal and comment text blanked to spaces, and the brace depth before each character. */
export interface Scanned {
  readonly code: string;
  readonly depth: Int32Array;
  /** The count of open `(` before each character, never below 0. */
  readonly round: Int32Array;
}

/**
 * owns: [[memod-line-reader]]
 * pre: `literalEnd(source, i)` returns the index after the string or character literal that starts at `i`, or undefined when none starts there.
 * post: `code` has the length and line breaks of `source`; text in `//` comments, nested block comments and literals is spaces.
 * post: `depth[i]` is the count of open braces before character `i`, never below 0; braces in blanked text do not count.
 * post: an unterminated comment or literal ends at the end of the source; the scan never throws.
 */
export function scanBraces(source: string, literalEnd: (source: string, at: number) => number | undefined): Scanned {
  const code = source.split("");
  const depth = new Int32Array(source.length + 1);
  const round = new Int32Array(source.length + 1);
  let d = 0;
  let r = 0;
  let i = 0;
  const blankTo = (end: number) => {
    for (const stop = Math.min(Math.max(end, i + 1), source.length); i < stop; i++) {
      depth[i] = d;
      round[i] = r;
      if (code[i] !== "\n") code[i] = " ";
    }
  };
  while (i < source.length) {
    const c = source[i]!;
    if (c === "/" && source[i + 1] === "/") {
      const nl = source.indexOf("\n", i);
      blankTo(nl < 0 ? source.length : nl);
    } else if (c === "/" && source[i + 1] === "*") {
      let open = 1;
      let k = i + 2;
      while (k < source.length && open > 0) {
        if (source[k] === "/" && source[k + 1] === "*") (open++, (k += 2));
        else if (source[k] === "*" && source[k + 1] === "/") (open--, (k += 2));
        else k++;
      }
      blankTo(k);
    } else {
      const end = literalEnd(source, i);
      if (end !== undefined) blankTo(end);
      else {
        depth[i] = d;
        round[i] = r;
        if (c === "{") d++;
        else if (c === "}") d = Math.max(0, d - 1);
        else if (c === "(") r++;
        else if (c === ")") r = Math.max(0, r - 1);
        i++;
      }
    }
  }
  depth[source.length] = d;
  round[source.length] = r;
  return { code: code.join(""), depth, round };
}

export interface Declared {
  readonly symbol: string;
  readonly exported: boolean;
  readonly typeOnly: boolean;
}

export interface Language {
  /**
   * `//!`: the header is the leading run of `//!` lines. `///`: the header is the first run of `///` lines, when it holds `module:`.
   * `/**`: docs are block comments, and the header is the first one before every declaration, when it holds `module:`.
   */
  readonly header: "//!" | "///" | "/**";
  /** True for a line that may stand before the header, besides blank lines and plain `//` lines. */
  readonly beforeHeader: (line: string) => boolean;
  /** True for a line that holds only attributes; such lines may stand between a doc comment and its declaration. */
  readonly isAttribute: (line: string) => boolean;
  /** For an attribute over several lines: its first line and its last line. Absent when the language writes none. */
  readonly attributeSpan?: { readonly opens: (line: string) => boolean; readonly closes: (line: string) => boolean };
  /** The declaration that starts on this blanked, trimmed line, given the attribute lines above it. */
  readonly declare: (line: string, attributes: readonly string[]) => Declared | undefined;
  /** True when a declaration with no body and no `;` ends at the end of its line. */
  readonly endsAtLineEnd: boolean;
}

/**
 * owns: [[memod-line-reader]]
 * post: the file header that `tags` state, or undefined when they hold no `module:` tag.
 */
export function headerOf(tags: readonly Tag[]): FileRecord["header"] {
  const module = tags.find((t): t is Extract<Tag, { kind: "module" }> => t.kind === "module");
  if (module === undefined) return undefined;
  return {
    module: module.topic as TopicSlug,
    pure: tags.some((t) => t.kind === "boundary" && t.pure),
    allowedImports: tags.flatMap((t) => (t.kind === "imports" ? t.specifiers : [])),
    tags,
  };
}

const isDocLine = (line: string) => /^\s*\/\/\/(?!\/)/.test(line);
const isPlainComment = (line: string) => /^\s*\/\/(?![/!])/.test(line) || /^\s*\/\/\/\//.test(line);
/** The lines of a KDoc block comment without its two markers. */
function blockBody(lines: readonly string[]): string[] {
  const out = [...lines];
  out[0] = out[0]!.replace(/^\s*\/\*\*/, "");
  out[out.length - 1] = out.at(-1)!.replace(/\*\/\s*$/, "");
  return out;
}

/** The text after the marker and one optional space. */
const body = (line: string) => line.trimStart().slice(3).replace(/^ /, "");

/**
 * owns: [[memod-line-reader]]
 * post: the index after the declaration that starts at `start`: its first brace pair outside parentheses and brackets, its `;`, or, when `endsAtLineEnd`, its line end; the end of the source when none comes.
 */
export function declarationEnd({ code, depth }: Pick<Scanned, "code" | "depth">, start: number, endsAtLineEnd: boolean): number {
  let round = 0;
  for (let p = start; p < code.length; p++) {
    const c = code[p];
    if (c === "(" || c === "[") round++;
    else if (c === ")" || c === "]") round = Math.max(0, round - 1);
    else if (c === "{") {
      let q = p + 1;
      while (q < code.length && !(code[q] === "}" && depth[q] === depth[p]! + 1)) q++;
      if (round === 0) return Math.min(q + 1, code.length);
      p = q; // a brace pair in parentheses, such as a default closure, is part of the signature
    } else if (round === 0 && (c === ";" || (endsAtLineEnd && c === "\n"))) return c === ";" ? p + 1 : p;
  }
  return code.length;
}

/**
 * owns: [[memod-line-reader]]
 * pre: `scanned` is `scanBraces` of `source`.
 * post: one SymbolRecord per line at brace depth 0, outside parentheses, that `language.declare` accepts, at that line; its tags come from the `///` lines (for a `/**` language, the KDoc block comment) directly above it, or above the attributes above it, also an attribute over several lines.
 * post: a blank line or a plain comment between the `///` lines and the declaration detaches them.
 * post: the header follows `language.header`; header lines are never the doc comment of a declaration.
 * post: every symbol carries `codeHash`, a hash of the source from the declaration's first token to its closing brace, its `;` or, when `endsAtLineEnd`, its line end; the doc comment and attribute lines are not in it.
 * post: a malformed tag becomes a malformed-tag Finding at its file line; reading never throws on bad input.
 */
export function readLines(file: string, source: string, scanned: Scanned, language: Language, imports: FileRecord["imports"]): Extracted {
  const raw = source.split("\n");
  const blanked = scanned.code.split("\n");
  const starts: number[] = [];
  for (let at = 0, n = 0; n < raw.length; n++) {
    starts.push(at);
    at += raw[n]!.length + 1;
  }
  const problems: Finding[] = [];
  const tagsOf = (firstLine: number, lines: readonly string[]): readonly Tag[] => {
    const r = parseTags(lines.join("\n"));
    if (r.ok) return r.tags;
    problems.push({ rule: "malformed-tag", file, line: firstLine + r.line - 1, message: r.reason });
    return [];
  };

  const block = language.header === "/**";
  const isBlockStart = (k: number) => blanked[k]!.trim() === "" && /^\s*\/\*\*(?!\/)/.test(raw[k]!);
  let n = 0;
  if (block) while (n < raw.length && !isBlockStart(n) && language.declare(blanked[n]!.trim(), []) === undefined) n++;
  else while (n < raw.length && (raw[n]!.trim() === "" || isPlainComment(raw[n]!) || language.beforeHeader(raw[n]!.trim()))) n++;
  const headerStart = n;
  const isHeaderLine = language.header === "//!" ? (l: string) => /^\s*\/\/!/.test(l) : isDocLine;
  if (!block) while (n < raw.length && isHeaderLine(raw[n]!)) n++;
  else if (n < raw.length && isBlockStart(n)) {
    while (n < raw.length && !raw[n]!.includes("*/")) n++;
    n = Math.min(n + 1, raw.length);
  }
  const headerLines = block ? (n > headerStart ? blockBody(raw.slice(headerStart, n)) : []) : raw.slice(headerStart, n).map(body);
  const reserved = language.header === "//!" || headerLines.some((l) => /^\s*\*?\s*module:/.test(l));
  const headerEnd = reserved ? n : headerStart;
  const headerTags = reserved && headerLines.length > 0 ? tagsOf(headerStart + 1, headerLines) : [];
  const header = headerOf(headerTags);

  const symbols: SymbolRecord[] = [];
  for (let line = headerEnd; line < raw.length; line++) {
    if (scanned.depth[starts[line]!] !== 0 || scanned.round[starts[line]!] !== 0) continue;
    let top = line;
    for (;;) {
      if (top > headerEnd && language.isAttribute(raw[top - 1]!.trim())) top--;
      else {
        // An attribute over several lines: from the line that closes it up to the line that opens it, with no blank line between.
        // A comment line is never part of one: `/// owns: [[t]]` also ends with `]`.
        const span = language.attributeSpan;
        const text = (n: number) => raw[n]!.trim();
        const inside = (n: number) => n >= headerEnd && text(n) !== "" && !text(n).startsWith("//");
        let open = top - 1;
        if (span === undefined || !inside(open) || !span.closes(text(open))) break;
        while (inside(open) && !span.opens(text(open))) open--;
        if (!inside(open)) break;
        top = open;
      }
    }
    const declared = language.declare(blanked[line]!.trim(), raw.slice(top, line).map((l) => l.trim()));
    if (declared === undefined) continue;
    const docEnd = top;
    if (!block) while (top > headerEnd && isDocLine(raw[top - 1]!)) top--;
    else if (top > headerEnd && raw[top - 1]!.trimEnd().endsWith("*/")) {
      let open = top - 1;
      while (open > headerEnd && blanked[open]!.trim() === "" && !/^\s*\/\*/.test(raw[open]!)) open--;
      if (isBlockStart(open)) top = open;
    }
    const docLines = block ? (top < docEnd ? blockBody(raw.slice(top, docEnd)) : []) : raw.slice(top, docEnd).map(body);
    const tags = top < docEnd ? tagsOf(top + 1, docLines) : [];
    const start = starts[line]! + (raw[line]!.length - raw[line]!.trimStart().length);
    const codeHash = createHash("sha256").update(source.slice(start, declarationEnd(scanned, start, language.endsAtLineEnd))).digest("hex").slice(0, 16);
    symbols.push({
      id: `${file}#${declared.symbol}`,
      file,
      symbol: declared.symbol,
      line: line + 1,
      exported: declared.exported,
      ...(declared.typeOnly ? { typeOnly: true } : {}),
      tags,
      codeHash,
    });
  }
  return { file: { file, header, imports }, symbols, problems };
}

/**
 * The 1-based line of character `at`.
 * owns: [[memod-line-reader]]
 */
export function lineOf(source: string, at: number): number {
  let line = 1;
  for (let i = source.indexOf("\n"); i >= 0 && i < at; i = source.indexOf("\n", i + 1)) line++;
  return line;
}
