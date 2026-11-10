/**
 * module: [[memod-extract]]
 * boundary: pure
 * imports: node:crypto, oxc-parser, ./types.ts, ./tags.pure.ts
 * decided: oxc-parser over the typescript package because TypeScript 7 exposes its JS API only under unstable exports
 */
import { createHash } from "node:crypto";
import { parseSync } from "oxc-parser";
import { parseTags } from "./tags.pure.ts";
import type { FileRecord, Finding, SymbolRecord, Tag, TopicSlug } from "./types.ts";

type Statement = ReturnType<typeof parseSync>["program"]["body"][number];
type Comment = ReturnType<typeof parseSync>["comments"][number];

export interface Extracted {
  readonly file: FileRecord;
  readonly symbols: readonly SymbolRecord[];
  readonly problems: readonly Finding[];
}

function lineAt(source: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset; i++) if (source.charCodeAt(i) === 10) line++;
  return line;
}

function isDoc(c: Comment): boolean {
  return c.type === "Block" && c.value.startsWith("*");
}

/** The doc comment directly before `start`, with only whitespace between. */
function leadingDoc(source: string, comments: readonly Comment[], start: number): Comment | undefined {
  let found: Comment | undefined;
  for (const c of comments) if (c.end <= start) found = c;
  if (found === undefined || !isDoc(found)) return undefined;
  return source.slice(found.end, start).trim() === "" ? found : undefined;
}

function declaredNames(node: Statement): readonly string[] {
  switch (node.type) {
    case "FunctionDeclaration":
    case "ClassDeclaration":
      return node.id === null ? [] : [node.id.name];
    case "VariableDeclaration":
      return node.declarations.flatMap((d) => (d.id.type === "Identifier" ? [d.id.name] : []));
    case "TSInterfaceDeclaration":
    case "TSTypeAliasDeclaration":
    case "TSEnumDeclaration":
      return [node.id.name];
    default:
      return [];
  }
}

/**
 * owns: [[memod-extract]]
 * pre: `source` is the full text of the TypeScript file at `file`.
 * post: one SymbolRecord per top-level function, class, variable, interface, type alias and enum, with the tags of its leading doc comment; the last three carry `typeOnly`.
 * post: the file header is the first doc comment of the file when it holds a `module:` tag.
 * post: a symbol with a `verified` tag carries `codeHash`, a hash of its statement's text from the first token after the doc comment to its end; other symbols carry none.
 * post: a parse error or malformed tag becomes a problem Finding; extraction never throws on bad input.
 * decided: tags live in doc comments next to the code because a separate skeleton file drifts from the code
 */
export function extractRecords(file: string, source: string): Extracted {
  const parsed = parseSync(file, source);
  const problems: Finding[] = parsed.errors.map((e) => ({
    rule: "parse-error",
    file,
    line: lineAt(source, e.labels[0]?.start ?? 0),
    message: e.message,
  }));

  const tagsOf = (c: Comment): readonly Tag[] => {
    const r = parseTags(c.value);
    if (r.ok) return r.tags;
    problems.push({ rule: "malformed-tag", file, line: lineAt(source, c.start) + r.line - 1, message: r.reason });
    return [];
  };

  const first = parsed.comments[0];
  const firstTags = first !== undefined && isDoc(first) ? tagsOf(first) : [];
  const isHeader = firstTags.some((t) => t.kind === "module");
  const header: FileRecord["header"] = isHeader
    ? {
        module: firstTags.find((t): t is Extract<Tag, { kind: "module" }> => t.kind === "module")?.topic as
          | TopicSlug
          | undefined,
        pure: firstTags.some((t) => t.kind === "boundary" && t.pure),
        allowedImports: firstTags.flatMap((t) => (t.kind === "imports" ? t.specifiers : [])),
        tags: firstTags,
      }
    : undefined;

  const symbols: SymbolRecord[] = [];
  for (const stmt of parsed.program.body) {
    let decl: Statement = stmt;
    let exported = false;
    if (stmt.type === "ExportNamedDeclaration" && stmt.declaration !== null) {
      decl = stmt.declaration as Statement;
      exported = true;
    } else if (stmt.type === "ExportDefaultDeclaration") {
      const d = stmt.declaration;
      if (d.type !== "FunctionDeclaration" && d.type !== "ClassDeclaration") continue;
      decl = d as Statement;
      exported = true;
    }
    const names = declaredNames(decl);
    if (names.length === 0) continue;
    const doc = leadingDoc(source, parsed.comments, stmt.start);
    const tags = doc === undefined ? [] : doc === first ? (isHeader ? [] : firstTags) : tagsOf(doc);
    const codeHash = tags.some((t) => t.kind === "verified") ? createHash("sha256").update(source.slice(stmt.start, stmt.end)).digest("hex").slice(0, 16) : undefined;
    for (const symbol of names) {
      const typeOnly = decl.type === "TSInterfaceDeclaration" || decl.type === "TSTypeAliasDeclaration" || decl.type === "TSEnumDeclaration";
      symbols.push({ id: `${file}#${symbol}`, file, symbol, line: lineAt(source, stmt.start), exported, ...(typeOnly ? { typeOnly } : {}), tags, ...(codeHash === undefined ? {} : { codeHash }) });
    }
  }

  const imports = parsed.module.staticImports.map((i) => ({
    specifier: i.moduleRequest.value,
    line: lineAt(source, i.start),
    typeOnly: i.entries.length > 0 && i.entries.every((e) => e.isType),
  }));

  return { file: { file, header, imports }, symbols, problems };
}
