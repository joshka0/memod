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

export interface SymbolRecord {
  readonly id: SymbolId;
  readonly file: string;
  readonly symbol: string;
  readonly line: number;
  readonly exported: boolean;
  /** True for an interface, type alias or enum; absent for a value. */
  readonly typeOnly?: boolean;
  readonly tags: readonly Tag[];
  /** Hash of the symbol's code without its doc comment; only on a symbol that carries a `verified` tag. */
  readonly codeHash?: string;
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
