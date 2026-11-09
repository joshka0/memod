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
  | { readonly kind: "post"; readonly text: string };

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
}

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
}

export type LintRule =
  | "duplicate-owner"
  | "stale-premise"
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
