/**
 * module: [[memod-extract-zig]]
 * boundary: pure
 * imports: node:crypto, ./types.ts, ./tags.pure.ts, ./extract.pure.ts, ./line-reader.pure.ts
 * decided: a line scanner over zig source over a Zig grammar package because memod needs only top-level declarations, doc comments and imports, and no maintained Zig parser runs in Node without a native build
 */
import { createHash } from "node:crypto";
import type { Extracted } from "./extract.pure.ts";
import { declarationEnd } from "./line-reader.pure.ts";
import { parseTags } from "./tags.pure.ts";
import type { FileRecord, Finding, SymbolRecord, Tag, TopicSlug } from "./types.ts";

/** The source with string, character and comment text blanked to spaces, and the brace depth before each character. */
function scan(source: string): { readonly code: string; readonly depth: Int32Array } {
  const code = source.split("");
  const depth = new Int32Array(source.length + 1);
  let d = 0;
  let i = 0;
  const blankTo = (end: number) => {
    for (let k = i; k < end; k++) {
      depth[k] = d;
      if (code[k] !== "\n") code[k] = " ";
    }
    i = end;
  };
  const lineEnd = (from: number) => {
    const nl = source.indexOf("\n", from);
    return nl < 0 ? source.length : nl;
  };
  while (i < source.length) {
    const c = source[i]!;
    if (c === "/" && source[i + 1] === "/") blankTo(lineEnd(i));
    else if (c === "\\" && source[i + 1] === "\\") blankTo(lineEnd(i));
    else if (c === '"' || c === "'") {
      // Keep the quotes, blank the text between them; a literal ends at its closing quote or the line end.
      let k = i + 1;
      while (k < source.length && source[k] !== c && source[k] !== "\n") k += source[k] === "\\" ? 2 : 1;
      depth[i] = d;
      i++;
      blankTo(Math.min(k, source.length));
      if (i < source.length && source[i] === c) depth[i++] = d;
    } else {
      depth[i] = d;
      if (c === "{") d++;
      else if (c === "}") d = Math.max(0, d - 1);
      i++;
    }
  }
  depth[source.length] = d;
  return { code: code.join(""), depth };
}

const DECL =
  /^(pub\s+)?(?:(?:export|extern(?:\s+"[^"\n]*")?|inline|noinline|threadlocal)\s+)*(?:fn|const|var)\s+([A-Za-z_][A-Za-z0-9_]*|@"[^"\n]*")/;
const IMPORT = /@import\s*\(\s*"/g;

/** The text after `//!` or `///` and one optional space. */
const body = (line: string, marker: string) => line.trimStart().slice(marker.length).replace(/^ /, "");
const isDocLine = (line: string) => /^\s*\/\/\/(?!\/)/.test(line);
const isHeaderLine = (line: string) => /^\s*\/\/!/.test(line);

/**
 * owns: [[memod-extract-zig]]
 * pre: `source` is the full text of the Zig file at `file`.
 * post: one SymbolRecord per top-level `fn`, `const` and `var`; `pub` makes it exported; its tags come from the `///` lines directly above it.
 * post: every symbol carries `codeHash`, a hash of the source from the declaration's first token to its first brace pair outside parentheses and brackets or its `;`, by `declarationEnd`; the doc comment is not in it.
 * decided: `verified:` stays a malformed tag in Zig because accepting it changes lint findings, a decision ADR 0004 leaves open
 * post: the file header is the leading run of `//!` lines when it holds a `module:` tag.
 * post: one import per `@import("...")` outside strings and comments, at any depth, never type-only.
 * decided: imports count at any depth because Zig allows `@import` inside a function or test, and a pure file must not hide an io import there
 * post: a malformed tag becomes a malformed-tag Finding at its file line; extraction never throws on bad input.
 */
export function extractZigRecords(file: string, source: string): Extracted {
  const { code, depth } = scan(source);
  const raw = source.split("\n");
  const blanked = code.split("\n");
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

  let n = 0;
  while (n < raw.length && raw[n]!.trim() === "") n++;
  const headerStart = n;
  while (n < raw.length && isHeaderLine(raw[n]!)) n++;
  const headerLines = raw.slice(headerStart, n).map((l) => body(l, "//!"));
  const headerTags = headerLines.length > 0 ? tagsOf(headerStart + 1, headerLines) : [];
  const module = headerTags.find((t): t is Extract<Tag, { kind: "module" }> => t.kind === "module");
  const header: FileRecord["header"] =
    module === undefined
      ? undefined
      : {
          module: module.topic as TopicSlug,
          pure: headerTags.some((t) => t.kind === "boundary" && t.pure),
          allowedImports: headerTags.flatMap((t) => (t.kind === "imports" ? t.specifiers : [])),
          tags: headerTags,
        };

  const symbols: SymbolRecord[] = [];
  for (let line = 0; line < raw.length; line++) {
    if (depth[starts[line]!] !== 0) continue;
    const m = DECL.exec(blanked[line]!.trimStart());
    if (m === null) continue;
    let top = line;
    while (top > 0 && isDocLine(raw[top - 1]!) && depth[starts[top - 1]!] === 0) top--;
    const tags = top < line ? tagsOf(top + 1, raw.slice(top, line).map((l) => body(l, "///"))) : [];
    const symbol = m[2]!.startsWith("@") ? m[2]!.slice(2, -1) : m[2]!;
    if (tags.some((t) => t.kind === "verified")) problems.push({ rule: "malformed-tag", file, line: line + 1, message: "verified: is not supported in Zig files" });
    const start = starts[line]! + (raw[line]!.length - raw[line]!.trimStart().length);
    const codeHash = createHash("sha256").update(source.slice(start, declarationEnd({ code, depth }, start, false))).digest("hex").slice(0, 16);
    symbols.push({ id: `${file}#${symbol}`, file, symbol, line: line + 1, exported: m[1] !== undefined, tags, codeHash });
  }

  const imports: FileRecord["imports"][number][] = [];
  for (const m of code.matchAll(IMPORT)) {
    const open = m.index + m[0].length;
    const close = source.indexOf('"', open);
    const nl = source.indexOf("\n", open);
    if (close < 0 || (nl >= 0 && nl < close)) continue;
    const line = source.slice(0, m.index).split("\n").length;
    imports.push({ specifier: source.slice(open, close), line, typeOnly: false });
  }

  return { file: { file, header, imports }, symbols, problems };
}
