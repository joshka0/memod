/**
 * module: [[memod-extract-elixir]]
 * boundary: pure
 * imports: node:crypto, ./types.ts, ./extract.pure.ts, ./tags.pure.ts, ./line-reader.pure.ts, ./elixir-scan.pure.ts
 * decided: a word scan over Elixir source over the Elixir compiler because memod needs only module functions, their docs and the module names they use, and the compiler does not run in Node
 */
import { createHash } from "node:crypto";
import { type ElixirScan, literalEnd, scanElixir, statementEnd } from "./elixir-scan.pure.ts";
import type { Extracted } from "./extract.pure.ts";
import { headerOf, lineOf } from "./line-reader.pure.ts";
import { parseTags } from "./tags.pure.ts";
import type { FileRecord, Finding, SymbolRecord, Tag } from "./types.ts";

/** The text lines of a doc or comment run, and the file line of the first one. */
interface Doc {
  readonly line: number;
  readonly lines: string[];
}

/** The literal value of the `@doc` or `@moduledoc` whose name ends at `from`: `false` for `false`, undefined for any other value. */
function docValue(source: string, from: number, line: number): Doc | false | undefined {
  let p = from;
  while (source[p] === " " || source[p] === "\t") p++;
  const end = literalEnd(source, p);
  if (end === undefined) return /^false(?!\w)/.test(source.slice(p, p + 6)) ? false : undefined;
  const text = source.slice(p, end).replace(/^~[A-Za-z0-9]+/, "").replace(/[A-Za-z]+$/, "");
  const quote = /^(?:"""|''')/.test(text) ? 3 : 1;
  return { line, lines: text.slice(quote, Math.max(quote, text.length - quote)).split("\n") };
}

const FUNCTION = /^(def|defp|defmacro|defmacrop|defguard|defguardp|defdelegate)\s+([a-z_][A-Za-z0-9_]*[?!]?)\s*(?:$|[(,]|(?:do|when)(?![\w?!]))/;
const NAME = String.raw`(?:__MODULE__|[A-Z]\w*)(?:\.[A-Z]\w*)*`;
const ALIAS = new RegExp(String.raw`(?<![\w.:@])alias\s+(${NAME})(?:\.\{([^}]*)\})?(?:\s*,\s*as:\s*([A-Z]\w*))?`, "g");
const USED = new RegExp(String.raw`(?<![\w.:])${NAME}(?!\w)`, "g");

/** The module names the code uses, with aliases expanded; the file's own modules are left out. */
function importsOf(scan: ElixirScan, source: string, own: ReadonlySet<string>): FileRecord["imports"] {
  const { code, frames } = scan;
  const moduleAt = (at: number): string | undefined => {
    let f = scan.frame[at]!;
    while (f >= 0 && frames[f]!.kind !== "module" && frames[f]!.kind !== "protocol") f = frames[f]!.parent;
    return f >= 0 ? frames[f]!.name : undefined;
  };
  const aliases = new Map<string, string>();
  // A module in a module is known by its short name in the rest of the file.
  for (const name of own) {
    const parent = [...own].filter((o) => name.startsWith(`${o}.`)).sort((a, b) => b.length - a.length)[0];
    if (parent !== undefined) aliases.set(name.slice(parent.length + 1).split(".")[0]!, `${parent}.${name.slice(parent.length + 1).split(".")[0]}`);
  }
  const expand = (name: string, at: number): string => {
    const [head, ...rest] = name.split(".");
    const full = head === "__MODULE__" ? moduleAt(at) ?? head : aliases.get(head!) ?? head!;
    return [full, ...rest].join(".");
  };
  const seen = new Map<string, number>();
  const use = (name: string, at: number) => {
    if (name !== "__MODULE__" && !own.has(name) && !seen.has(name)) seen.set(name, at);
  };
  const groups: (readonly [number, number])[] = []; // the `{...}` of each `alias A.{B, C}`: its names are read here, not as plain uses
  for (const m of code.matchAll(ALIAS)) {
    const base = expand(m[1]!, m.index);
    if (m[2] === undefined) aliases.set(m[3] ?? base.split(".").at(-1)!, base);
    else {
      const open = code.indexOf("{", m.index);
      groups.push([open, open + m[2].length + 1]);
      for (const part of m[2].split(",").map((p) => p.trim()))
        if (/^[A-Z][\w.]*$/.test(part)) {
          aliases.set(part.split(".").at(-1)!, `${base}.${part}`);
          use(`${base}.${part}`, open);
        }
    }
  }
  for (const m of code.matchAll(USED)) {
    if (/def(?:module|protocol)\s+$/.test(code.slice(Math.max(0, m.index - 16), m.index))) continue;
    if (code.startsWith(".{", m.index + m[0].length) || groups.some(([from, to]) => m.index > from && m.index < to)) continue;
    use(expand(m[0], m.index), m.index);
  }
  return [...seen]
    .sort((a, b) => a[1] - b[1])
    .map(([specifier, at]) => ({ specifier, line: lineOf(source, at), typeOnly: false }));
}

/**
 * owns: [[memod-extract-elixir]]
 * pre: `source` is the full text of the Elixir file at `file`.
 * post: one SymbolRecord per function name in each module (`defmodule`, `defprotocol`, `defimpl`), at its first clause: `def`, `defp`, `defmacro`, `defmacrop`, `defguard`, `defguardp` and `defdelegate` lines directly in the module body.
 * post: a function of the first module has its bare name; a function of another module has that module's name in front, without the first module's name when it is nested in it.
 * post: `def`, `defmacro`, `defguard` and `defdelegate` are exported, except under `@impl` and in a `defimpl`; a head in a `defprotocol` carries `typeOnly`.
 * decided: an `@impl` function and a `defimpl` function need no topic because the behaviour or protocol calls them and no other code names them, so a required topic there would be filler
 * post: tags come from the `@doc` before the function in its module, used once; without one, from the `#` lines directly above the function or above its attribute lines.
 * decided: `#` lines also carry tags because Elixir discards the `@doc` of a private function, and a `defp` can hold verified code
 * post: the file header is the `@moduledoc` of the first module when it holds a `module:` tag.
 * post: every symbol carries `codeHash`, a hash of every clause of the function in its module, each from its `def` to the end of its statement, and `endLine`, the 1-based last line of the last clause; docs, comments above it and attributes are not in it.
 * post: one import per module name that the code uses, at its first use, with `alias` expanded; `modules` lists the modules the file defines.
 * post: a malformed tag becomes a malformed-tag Finding at its file line; extraction never throws on bad input.
 */
export function extractElixirRecords(file: string, source: string): Extracted {
  const scan = scanElixir(source);
  const { code, frames } = scan;
  const problems: Finding[] = [];
  const tagsOf = (doc: Doc): readonly Tag[] => {
    const r = parseTags(doc.lines.join("\n"));
    if (r.ok) return r.tags;
    problems.push({ rule: "malformed-tag", file, line: doc.line + r.line - 1, message: r.reason });
    return [];
  };
  const first = frames.findIndex((f) => f.kind !== "block");
  const prefixOf = (f: number): string => {
    if (f === first) return "";
    const [name, root] = [frames[f]!.name, frames[first]!.name];
    return `${frames[f]!.kind !== "impl" && name.startsWith(`${root}.`) ? name.slice(root.length + 1) : name}.`;
  };

  const raw = source.split("\n");
  const starts: number[] = [];
  for (let at = 0, n = 0; n < raw.length; n++) {
    starts.push(at);
    at += raw[n]!.length + 1;
  }
  let header: FileRecord["header"];
  let headerRead = false;
  const docs = new Map<number, Doc>();
  const impl = new Set<number>();
  let comment: Doc | undefined;
  const found: Omit<SymbolRecord, "codeHash" | "endLine">[] = [];
  const clauses = new Map<string, { readonly at: number; readonly code: string[]; end: number }>();
  for (let n = 0; n < raw.length; n++) {
    const s = starts[n]! + (raw[n]!.length - raw[n]!.trimStart().length);
    const text = code.slice(s, starts[n]! + raw[n]!.length).trimEnd();
    if (text === "") {
      if (scan.comment[s] === 1) (comment ??= { line: n + 1, lines: [] }).lines.push(raw[n]!.trimStart().slice(1));
      else comment = undefined;
      continue;
    }
    const f = scan.frame[s]!;
    if (f < 0 || frames[f]!.kind === "block" || scan.bracket[s] !== 0) {
      comment = undefined;
      continue;
    }
    const end = statementEnd(scan, s);
    const skip = () => {
      while (n + 1 < raw.length && starts[n + 1]! <= end) n++;
    };
    const attribute = /^@(\w+)/.exec(text)?.[1];
    if (attribute !== undefined) {
      if (attribute === "doc" || attribute === "moduledoc") {
        const doc = docValue(source, s + 1 + attribute.length, n + 1);
        if (attribute === "doc") {
          if (doc === false) docs.delete(f);
          else if (doc !== undefined) docs.set(f, doc);
        } else if (f === first && !headerRead) {
          headerRead = true;
          if (doc !== false && doc !== undefined && doc.lines.some((l) => /^\s*module:/.test(l))) header = headerOf(tagsOf(doc));
        }
      } else if (attribute === "impl") impl.add(f);
      skip();
      continue;
    }
    const fn = FUNCTION.exec(text);
    if (fn === null || fn[2] === "unquote") {
      comment = undefined;
      continue;
    }
    const symbol = prefixOf(f) + fn[2]!;
    const known = clauses.get(`${f}\0${symbol}`);
    if (known !== undefined) {
      known.code.push(source.slice(s, end));
      known.end = end;
    } else {
      const doc = docs.get(f) ?? comment;
      clauses.set(`${f}\0${symbol}`, { at: found.length, code: [source.slice(s, end)], end });
      found.push({
        id: `${file}#${symbol}`,
        file,
        symbol,
        line: n + 1,
        exported: !fn[1]!.endsWith("p") && frames[f]!.kind !== "impl" && !impl.has(f),
        ...(frames[f]!.kind === "protocol" ? { typeOnly: true } : {}),
        tags: doc === undefined ? [] : tagsOf(doc),
      });
    }
    docs.delete(f);
    impl.delete(f);
    comment = undefined;
    skip();
  }
  const symbols: SymbolRecord[] = [...clauses.values()].map(({ at, code: parts, end }) => ({
    ...found[at]!,
    codeHash: createHash("sha256").update(parts.join("\n")).digest("hex").slice(0, 16),
    endLine: lineOf(source, Math.max(starts[found[at]!.line - 1]!, end - 1)),
  }));

  const modules = frames.filter((f) => f.kind === "module" || f.kind === "protocol").map((f) => f.name);
  return { file: { file, header, imports: importsOf(scan, source, new Set(modules)), modules }, symbols, problems };
}
