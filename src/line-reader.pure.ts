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
  /** For each `(`, `)`, `[`, `]`, `{` and `}` of `code`: the index of its partner; an opener never closed pairs with the code length, a closer that closes nothing has -1, as has every other index. */
  readonly partner: Int32Array;
}

const blank = (text: string) => (text.includes("\n") ? text.replace(/[^\n]/g, " ") : " ".repeat(text.length));

/**
 * owns: [[memod-line-reader]]
 * pre: `literalEnd(source, i)` returns the index after the string or character literal that starts at `i`, or undefined when none starts there.
 * pre: `literalStart` matches at every index where `literalEnd` can return a value; text between its matches holds no literal.
 * post: `code` has the length and line breaks of `source`; text in `//` comments, nested block comments and literals is spaces.
 * post: `depth[i]` is the count of open braces before character `i`, never below 0; braces in blanked text do not count.
 * post: `partner` pairs the brackets of `code` both ways; a closer of another kind than the innermost opener closes the nearest opener of its kind, and the openers inside it pair with the code length.
 * post: an unterminated comment or literal ends at the end of the source; the scan never throws.
 * decided: the scan jumps over plain code to the next comment, literal or bracket, and copies runs of code, over a per-character array, because the array's split and join and a call per character dominated the time of a cold read
 */
export function scanBraces(source: string, literalEnd: (source: string, at: number) => number | undefined, literalStart: RegExp): Scanned {
  const jump = new RegExp(String.raw`[/{}()[\]]|(?:${literalStart.source})`, "g");
  const n = source.length;
  const depth = new Int32Array(n + 1);
  const round = new Int32Array(n + 1);
  const partner = new Int32Array(n + 1).fill(-1);
  const chunks: string[] = [];
  const stack: number[] = [];
  let kept = 0;
  let d = 0;
  let r = 0;
  let i = 0;
  const blankTo = (end: number) => {
    const stop = Math.min(Math.max(end, i + 1), n);
    depth.fill(d, i, stop);
    round.fill(r, i, stop);
    chunks.push(source.slice(kept, i), blank(source.slice(i, stop)));
    i = kept = stop;
  };
  const close = (want: number) => {
    let k = stack.length - 1;
    while (k >= 0 && source.charCodeAt(stack[k]!) !== want) k--;
    if (k < 0) return;
    while (stack.length > k + 1) partner[stack.pop()!] = n;
    const open = stack.pop()!;
    partner[open] = i;
    partner[i] = open;
  };
  while (i < n) {
    // Plain code up to the next index that can open a comment or a literal, or is a bracket, keeps the current depth.
    jump.lastIndex = i;
    const next = jump.exec(source)?.index ?? n;
    if (next > i) {
      depth.fill(d, i, next);
      round.fill(r, i, next);
      i = next;
      if (i >= n) break;
    }
    const c = source.charCodeAt(i);
    if (c === 47 && source.charCodeAt(i + 1) === 47) {
      const nl = source.indexOf("\n", i);
      blankTo(nl < 0 ? n : nl);
      continue;
    }
    if (c === 47 && source.charCodeAt(i + 1) === 42) {
      let open = 1;
      let k = i + 2;
      while (k < n && open > 0) {
        const x = source.charCodeAt(k);
        if (x === 47 && source.charCodeAt(k + 1) === 42) (open++, (k += 2));
        else if (x === 42 && source.charCodeAt(k + 1) === 47) (open--, (k += 2));
        else k++;
      }
      blankTo(k);
      continue;
    }
    const end = literalEnd(source, i);
    if (end !== undefined) {
      blankTo(end);
      continue;
    }
    depth[i] = d;
    round[i] = r;
    if (c === 123) (d++, stack.push(i));
    else if (c === 125) (d = Math.max(0, d - 1), close(123));
    else if (c === 40) (r++, stack.push(i));
    else if (c === 41) (r = Math.max(0, r - 1), close(40));
    else if (c === 91) stack.push(i);
    else if (c === 93) close(91);
    i++;
  }
  depth[n] = d;
  round[n] = r;
  for (const open of stack) partner[open] = n;
  chunks.push(source.slice(kept));
  return { code: chunks.join(""), depth, round, partner };
}

export interface Declared {
  readonly symbol: string;
  readonly exported: boolean;
  readonly typeOnly: boolean;
}

/** A declaration inside a container, which `readLines` records as a member. */
export interface Member {
  /** Its name with its containers, as the reader forms it. */
  readonly symbol: string;
  /** The index of its first token. */
  readonly start: number;
  readonly exported: boolean;
  readonly typeOnly: boolean;
}

const WORD_CODE = new Uint8Array(128);
for (let c = 0; c < 128; c++) WORD_CODE[c] = (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 ? 1 : 0;

/**
 * owns: [[memod-line-reader]]
 * post: true for the char code of `[A-Za-z0-9_]`.
 */
export const isWord = (c: number): boolean => c < 128 && WORD_CODE[c] === 1;

/**
 * owns: [[memod-line-reader]]
 * post: the last index at or before `at` that is not whitespace, or -1.
 */
export function back(code: string, at: number): number {
  while (at >= 0) {
    const c = code.charCodeAt(at);
    if (c !== 32 && c !== 10 && c !== 9 && c !== 13) break;
    at--;
  }
  return at;
}

/**
 * owns: [[memod-line-reader]]
 * post: the first index at or after `at` that is not whitespace, or the code length.
 */
export function forward(code: string, at: number): number {
  while (at < code.length) {
    const c = code.charCodeAt(at);
    if (c !== 32 && c !== 10 && c !== 9 && c !== 13) break;
    at++;
  }
  return at;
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
 * post: every symbol carries `codeHash`, a hash of the source from the declaration's first token to its closing brace, its `;` or, when `endsAtLineEnd`, its line end, and `endLine`, the 1-based last line of the same span; the doc comment and attribute lines are not in it.
 * post: a malformed tag becomes a malformed-tag Finding at its file line; reading never throws on bad input.
 * post: after them, one SymbolRecord per entry of `members`, in source order, with `member: true`, at the line of its first token; its tags, `codeHash` and `endLine` follow the same rules from that token, and a member that follows other code on its line has no doc comment.
 * decided: a member's malformed tag gives it no tags and no finding because lint reads no member yet, and its findings must not change before the step that makes lint read members (adr-0005)
 */
export function readLines(file: string, source: string, scanned: Scanned, language: Language, imports: FileRecord["imports"], members: readonly Member[] = []): Extracted {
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

  /** The first line of the attributes directly above `line`, also an attribute over several lines; `line` when none. */
  const attributeTop = (line: number): number => {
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
        if (span === undefined || !inside(open) || !span.closes(text(open))) return top;
        while (inside(open) && !span.opens(text(open))) open--;
        if (!inside(open)) return top;
        top = open;
      }
    }
  };
  /** The first line of the doc comment that ends right above line `top`; `top` when none. */
  const docTop = (top: number): number => {
    if (!block) while (top > headerEnd && isDocLine(raw[top - 1]!)) top--;
    else if (top > headerEnd && raw[top - 1]!.trimEnd().endsWith("*/")) {
      let open = top - 1;
      while (open > headerEnd && blanked[open]!.trim() === "" && !/^\s*\/\*/.test(raw[open]!)) open--;
      if (isBlockStart(open)) top = open;
    }
    return top;
  };
  const docText = (top: number, docEnd: number) => (block ? blockBody(raw.slice(top, docEnd)) : raw.slice(top, docEnd).map(body));
  /**
   * owns: [[memod-line-reader]]
   * post: the code hash and the 1-based last line of the declaration that starts at `start`, both from the one span `declarationEnd` gives; the doc comment and attribute lines are not in it.
   */
  const hashAt = (start: number): { readonly codeHash: string; readonly endLine: number } => {
    const end = declarationEnd(scanned, start, language.endsAtLineEnd);
    return { codeHash: createHash("sha256").update(source.slice(start, end)).digest("hex").slice(0, 16), endLine: lineOf(source, Math.max(start, end - 1)) };
  };

  const symbols: SymbolRecord[] = [];
  for (let line = headerEnd; line < raw.length; line++) {
    if (scanned.depth[starts[line]!] !== 0 || scanned.round[starts[line]!] !== 0) continue;
    const docEnd = attributeTop(line);
    const declared = language.declare(blanked[line]!.trim(), raw.slice(docEnd, line).map((l) => l.trim()));
    if (declared === undefined) continue;
    const top = docTop(docEnd);
    const tags = top < docEnd ? tagsOf(top + 1, docText(top, docEnd)) : [];
    const start = starts[line]! + (raw[line]!.length - raw[line]!.trimStart().length);
    symbols.push({
      id: `${file}#${declared.symbol}`,
      file,
      symbol: declared.symbol,
      line: line + 1,
      exported: declared.exported,
      ...(declared.typeOnly ? { typeOnly: true } : {}),
      tags,
      ...hashAt(start),
    });
  }
  let line = 0;
  for (const m of [...members].sort((a, b) => a.start - b.start)) {
    while (line + 1 < starts.length && starts[line + 1]! <= m.start) line++;
    // The doc comment of a member that starts its line, or follows only attributes on it.
    const before = blanked[line]!.slice(0, m.start - starts[line]!).trim();
    let tags: readonly Tag[] = [];
    if (before === "" || language.isAttribute(before)) {
      const docEnd = attributeTop(line);
      const top = docTop(docEnd);
      const parsed = top < docEnd ? parseTags(docText(top, docEnd).join("\n")) : undefined;
      if (parsed?.ok === true) tags = parsed.tags;
    }
    symbols.push({
      id: `${file}#${m.symbol}`,
      file,
      symbol: m.symbol,
      line: line + 1,
      exported: m.exported,
      ...(m.typeOnly ? { typeOnly: true } : {}),
      tags,
      ...hashAt(m.start),
      member: true,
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
