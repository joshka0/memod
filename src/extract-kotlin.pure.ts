/**
 * module: [[memod-extract-kotlin]]
 * boundary: pure
 * imports: ./types.ts, ./extract.pure.ts, ./line-reader.pure.ts
 * decided: a line reader over Kotlin source over the Kotlin compiler because memod needs only top-level declarations, KDoc comments and imports, and the compiler does not run in Node
 */
import type { Extracted } from "./extract.pure.ts";
import { type Language, lineOf, readLines, scanBraces } from "./line-reader.pure.ts";
import type { FileRecord } from "./types.ts";

/** The index after the `}` of the template whose `{` is at `open`; a literal inside it is skipped as a whole. */
function templateEnd(source: string, open: number): number {
  let depth = 0;
  for (let k = open; k < source.length; k++) {
    const inner = literalEnd(source, k);
    if (inner !== undefined) k = inner - 1;
    else if (source[k] === "{") depth++;
    else if (source[k] === "}" && --depth === 0) return k + 1;
  }
  return source.length;
}

/** Every index where `literalEnd` can find a literal: a quote. */
const LITERAL_START = /["']/;

/** The end of the string, raw string (`"""`) or char literal that starts at `at`. A template `${...}` can hold strings of its own. */
function literalEnd(source: string, at: number): number | undefined {
  const c = source[at];
  if (c === '"') {
    const raw = source.startsWith('"""', at);
    let k = at + (raw ? 3 : 1);
    while (k < source.length) {
      if (raw && source.startsWith('"""', k)) {
        k += 3;
        while (source[k] === '"') k++; // a raw string can end with quotes of its own
        return k;
      }
      if (!raw && source[k] === '"') return k + 1;
      if (!raw && source[k] === "\n") return k; // a one-line string ends at its line end at the latest
      if (source[k] === "$" && source[k + 1] === "{") k = templateEnd(source, k + 1);
      else k += !raw && source[k] === "\\" ? 2 : 1;
    }
    return source.length;
  }
  if (c === "'") {
    if (source[at + 1] === "\\") {
      let k = at + 2;
      while (k < source.length && source[k] !== "'" && source[k] !== "\n") k++;
      return source[k] === "'" ? (k === at + 2 ? k + 2 : k + 1) : undefined;
    }
    const wide = (source.codePointAt(at + 1) ?? 0) > 0xffff ? 1 : 0;
    return source[at + 2 + wide] === "'" && source[at + 1] !== "'" ? at + 3 + wide : undefined;
  }
  return undefined;
}

const ANNOTATION = String.raw`@[A-Za-z_][\w.:]*(?:\([^)]*\))?`;
const MODIFIER =
  "public|internal|private|protected|open|abstract|final|sealed|data|enum|annotation|value|inline|inner|const|lateinit|override|suspend|tailrec|operator|infix|external|expect|actual";
const DECLARATION = new RegExp(String.raw`^(?:${ANNOTATION}\s+)*((?:(?:${MODIFIER})\s+)*)(fun\s+interface|fun|val|var|class|interface|object|typealias)(?![\w$])\s*(.*)$`);
const ANNOTATION_LINE = new RegExp(String.raw`^(?:${ANNOTATION}\s*)+$`);
const IDENT = /^(?:`[^`\n]+`|[A-Za-z_]\w*)$/;
const SHAPES = new Set(["data", "enum", "sealed", "value", "annotation"]);

/** The symbol name in the text after `fun`, `val` or `var`: the last name before `(`, `:`, `=` or `by`, with its receiver type in front. */
function memberName(rest: string, keyword: string): string | undefined {
  let head = rest;
  for (let before = ""; before !== head; ) {
    before = head;
    head = head.replace(/<[^<>]*>/g, ""); // type parameters and type arguments, innermost first
  }
  head = head.slice(0, head.search(keyword === "fun" ? /\(|$/ : /[:=]|\sby\s|$/)).replace(/`[^`\n]+`|[?\s]/g, (m) => (m.startsWith("`") ? m : "")); // spaces stay in a backticked name
  const parts = head.split(".");
  if (!parts.every((p) => IDENT.test(p))) return undefined;
  return parts.slice(-2).join(".").replaceAll("`", "");
}

const KOTLIN: Language = {
  header: "/**",
  beforeHeader: () => false,
  isAttribute: (line) => ANNOTATION_LINE.test(line),
  attributeSpan: { opens: (line) => line.startsWith("@"), closes: (line) => line.endsWith(")") && !line.startsWith("*") && !line.startsWith("/*") },
  declare: (line) => {
    const m = DECLARATION.exec(line);
    if (m === null) return undefined;
    const modifiers = m[1]!.split(/\s+/);
    const keyword = m[2]!.replace(/\s+/, " ");
    const typeLike = keyword !== "fun" && keyword !== "val" && keyword !== "var";
    const symbol = typeLike ? /^(`[^`\n]+`|[A-Za-z_]\w*)/.exec(m[3]!)?.[1]?.replaceAll("`", "") : memberName(m[3]!, keyword);
    if (symbol === undefined || symbol === "") return undefined;
    return {
      symbol,
      exported: !modifiers.includes("private"),
      typeOnly: keyword === "interface" || keyword === "fun interface" || keyword === "typealias" || (keyword === "class" && modifiers.some((w) => SHAPES.has(w))),
    };
  },
  endsAtLineEnd: true,
};

/**
 * owns: [[memod-extract-kotlin]]
 * pre: `source` is the full text of the Kotlin file at `file`.
 * post: one SymbolRecord per top-level `fun`, `val`, `var`, `class`, `interface`, `object` and `typealias`; it is exported unless `private`; an extension has its receiver type in front (`String.slug`).
 * post: overloads of one name give one symbol, at the first one.
 * post: `interface`, `typealias`, and a `data`, `enum`, `sealed`, `value` or `annotation` class carry `typeOnly`.
 * decided: data, enum and sealed classes need no topic because they state the shape of data, as a TypeScript interface does, and a required topic on every UI state class would be filler
 * post: tags come from the KDoc block comment directly above a declaration; the file header is the first such comment before every declaration, when it holds a `module:` tag.
 * post: one import per `import` line, by its full name without `as`; a `.*` import keeps `.*`.
 * post: `modules` lists `<package>.<name>` for each exported symbol, an extension by its bare name.
 * post: `uses` lists `<package>.<name>` for each capitalised name and each called name in the code that the file does not declare or import.
 * decided: `uses` exists because Kotlin files of one package call each other with no import, and without it two such files that share a topic would always be duplicate owners
 * post: a malformed tag becomes a malformed-tag Finding at its file line; extraction never throws on bad input.
 */
export function extractKotlinRecords(file: string, source: string): Extracted {
  const scanned = scanBraces(source, literalEnd, LITERAL_START);
  const { code } = scanned;
  const imports: FileRecord["imports"][number][] = [];
  for (const m of code.matchAll(/^[ \t]*import[ \t]+([A-Za-z_`][\w`]*(?:\.[A-Za-z_`][\w`]*)*(?:\.\*)?)/gm))
    imports.push({ specifier: m[1]!.replaceAll("`", ""), line: lineOf(source, m.index + m[0].length), typeOnly: false });
  const all = readLines(file, source, scanned, KOTLIN, imports);
  const ids = new Set<string>();
  const read = { ...all, symbols: all.symbols.filter((s) => !ids.has(s.id) && ids.add(s.id)) }; // an overload is one symbol, at its first declaration
  const prefix = /^[ \t]*package[ \t]+([A-Za-z_`][\w.`]*)/m.exec(code)?.[1]?.replaceAll("`", "");
  const qualify = (name: string) => (prefix === undefined ? name : `${prefix}.${name}`);
  const simple = (name: string) => name.slice(name.lastIndexOf(".") + 1);
  const modules = [...new Set(read.symbols.filter((s) => s.exported).map((s) => qualify(simple(s.symbol))))];
  const known = new Set([...read.symbols.map((s) => simple(s.symbol)), ...imports.map((i) => simple(i.specifier))]);
  const used = new Set<string>();
  for (const m of code.matchAll(/(?<![\w@$`])(?:[A-Z]\w*|[a-z_]\w*(?=\s*[({]))/g)) if (!known.has(m[0])) used.add(qualify(m[0]));
  return { ...read, file: { ...read.file, modules, uses: [...used].sort() } };
}
