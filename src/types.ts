/**
 * module: [[memod-records]]
 * boundary: pure
 * imports: none
 */

/** `<scope>-<thing>` in lowercase kebab, as in fleet memory. */
export type TopicSlug = string & { readonly __brand: "TopicSlug" };

/** A fleet memory message address, such as `1234+1`. */
export type MemoRef = string & { readonly __brand: "MemoRef" };

export type Tag =
  | { readonly kind: "owns"; readonly topic: TopicSlug }
  | { readonly kind: "module"; readonly topic: TopicSlug }
  | { readonly kind: "boundary"; readonly pure: boolean }
  | { readonly kind: "imports"; readonly specifiers: readonly string[] }
  | { readonly kind: "decided"; readonly what: string; readonly because: string }
  | { readonly kind: "premise"; readonly ref: MemoRef }
  | { readonly kind: "pre"; readonly text: string }
  | { readonly kind: "post"; readonly text: string }
  | { readonly kind: "verified"; readonly check: string };

/** `<file>#<symbol>`: unique within one Index. */
export type SymbolId = string;

/**
 * A name a symbol's code uses, as the file itself shows it; the code graph resolves it to the declaring symbol.
 * decided: a reference names the import it came through, not the declaring symbol, because the records of one file must never depend on another file (adr-0002)
 */
export interface SymbolRef {
  /** A top-level name of the same file; or, through an import, the name the imported file exports: `default` for a default import, the member for `ns.member`. */
  readonly name: string;
  /** The specifier of the import the name came through; absent for a name of the same file. */
  readonly specifier?: string;
  /** True when every use is erased at run time: inside a type, or through `import type`. */
  readonly typeOnly: boolean;
}

/** A name a TypeScript or JavaScript file exports, and where its binding comes from. */
export type ExportRecord =
  /** `export function f`, `export { a as b }`, `export default x`: a top-level name of this file. */
  | { readonly name: string; readonly local: string }
  /** `export { x } from "./y"`, an exported import binding, `export * as ns from "./y"` (`imported` is `*`), or `export * from "./y"` (`name` and `imported` are `*`). */
  | { readonly name: string; readonly specifier: string; readonly imported: string };

export interface SymbolRecord {
  readonly id: SymbolId;
  readonly file: string;
  readonly symbol: string;
  readonly line: number;
  readonly exported: boolean;
  /** True for an interface, type alias or enum; absent for a value. */
  readonly typeOnly?: boolean;
  readonly tags: readonly Tag[];
  /**
   * The first 16 hex digits of the SHA-256 of the symbol's code without its doc comment, by its reader's rule.
   * decided: every symbol carries one because `memod history` and `memod graph --history` find a code change by comparing it across versions (adr-0004)
   */
  readonly codeHash: string;
  /** TypeScript and JavaScript: the names the symbol's code uses, sorted by specifier and name. Absent in a language whose reader finds no references. */
  readonly refs?: readonly SymbolRef[];
}

/**
 * The content of `memod.checks.json`: each formal check, its command, and the code hash of every symbol it covered when it last passed.
 * decided: the manifest stores code hashes, not a sync commit, because a commit cannot hold its own id and a shallow CI clone lacks old commits (adr-0001)
 */
export type Checks = Readonly<Record<string, { readonly run: string; readonly covered: Readonly<Record<SymbolId, string>> }>>;

export interface FileRecord {
  readonly file: string;
  /** Undefined when the file has no header comment. */
  readonly header:
    | {
        readonly module: TopicSlug | undefined;
        readonly pure: boolean;
        /** Import specifiers a pure module may use. */
        readonly allowedImports: readonly string[];
        readonly tags: readonly Tag[];
      }
    | undefined;
  readonly imports: readonly {
    readonly specifier: string;
    readonly line: number;
    /** True when every binding is a type, as in `import type { X }`. */
    readonly typeOnly: boolean;
  }[];
  /** The names the file declares for other files: Elixir modules, Kotlin `<package>.<name>`. An import of one of these names links the two files. */
  readonly modules?: readonly string[];
  /** Kotlin: `<package>.<name>` for each name the code uses with no import. A file whose `modules` hold one is linked. */
  readonly uses?: readonly string[];
  /** TypeScript and JavaScript: what the file exports, in the order oxc-parser lists it. Absent in other languages. */
  readonly exports?: readonly ExportRecord[];
}

export type LintRule =
  | "duplicate-owner"
  | "stale-premise"
  | "stale-verification"
  | "untagged-export"
  | "filler-topic"
  | "boundary-violation"
  | "malformed-tag"
  | "parse-error";

export interface Finding {
  readonly rule: LintRule;
  readonly file: string;
  readonly line: number;
  readonly message: string;
  /** The symbol a duplicate-owner or untagged-export finding is about. */
  readonly symbol?: string;
  /** The topic a duplicate-owner finding is about. */
  readonly topic?: TopicSlug;
}

export interface Index {
  readonly files: readonly FileRecord[];
  readonly symbols: readonly SymbolRecord[];
  /** Malformed tags and parse errors found while extracting. */
  readonly problems: readonly Finding[];
}

export type Signal = "sibling-topics" | "shared-premise" | "co-change" | "split-concept";

export interface Suggestion {
  readonly signals: readonly Signal[];
  readonly symbols: readonly SymbolRecord[];
  /** The shared topic prefix, premise ref, or commit SHAs behind the suggestion. */
  readonly evidence: readonly string[];
}

/** One commit and the files it touched. The shell computes this from git. */
export interface CommitTouch {
  readonly sha: string;
  readonly files: readonly string[];
}

/** One commit as `memod graph --history` shows it. The shell computes this from git. */
export interface CommitChanges {
  readonly sha: string;
  /** The author date in strict ISO 8601. */
  readonly date: string;
  readonly subject: string;
  /** The indexed files it touched, by their current path. */
  readonly files: readonly string[];
  /** The indexed symbols whose code or tags it changed. */
  readonly symbols: readonly SymbolId[];
}
