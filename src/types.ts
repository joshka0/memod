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
  /**
   * The 1-based, inclusive last line of the same span `codeHash` covers: the symbol's code without its doc comment (for a line reader, also without its attribute lines).
   * decided: the range comes from the one span the reader hashes, not from a second reading, because the graph must show exactly the code the hash covers (adr-0003, amendment 2026-11-13; adr-0004)
   */
  readonly endLine: number;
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
  /**
   * Rust and Swift: true for a declaration inside a container (a type, `impl`, `extension`, trait, protocol or inline `mod`), named with its containers; absent for a top-level symbol.
   * decided: membership is a field of the record, and the Index keeps members apart from `symbols`, because lint, topics, report and stats read `symbols` and their output must not change before the step that makes lint read members (adr-0005)
   */
  readonly member?: true;
}

/**
 * A Rust item the reader found at any depth outside macro bodies, as the code graph needs it to resolve names.
 * Items are listed in source order; `parent` is the index of the innermost item around it.
 */
export interface RustItem {
  readonly kind: "fn" | "impl" | "trait" | "mod" | "struct" | "enum" | "union" | "const" | "static" | "type" | "macro_rules";
  /** The item's name; for an `impl`, its type's base name (`Foo` for `impl<T> a::Foo<T>`). */
  readonly name: string;
  /** The innermost item around it, or -1. */
  readonly parent: number;
  /** True when it has a `{ }` body, as `mod x { }` has and `mod x;` has not. */
  readonly body?: true;
  /** The SymbolRecord name this item's code counts for: its own record, else the innermost enclosing one; absent when none, as for an item in an `extern` block. */
  readonly symbol?: string;
  /** An `impl` whose type has no base name, such as a tuple: it adds methods to no named type. */
  readonly unnamed?: true;
  /** `impl Trait for Type`: the trait's base name. */
  readonly trait?: string;
  /** `fn`: the return type as written, with `Self` replaced by the type of its `impl` or trait. */
  readonly returns?: string;
  /** A `struct` with named fields: each field's name and type as written. */
  readonly fields?: readonly (readonly [string, string])[];
}

/** A Rust `use` entry: the path it brings in, and the name it binds (`*` for a glob) in a module or function body. */
export interface RustUse {
  /** The item index of the module or function body it is in; -1 for the file's own module. */
  readonly scope: number;
  readonly path: readonly string[];
  readonly name: string;
}

/** What a Rust file's text says about the type of a receiver; the graph reads the type from the other files. */
export type RustType =
  /** A type as written: an annotation, a parameter's type, or `self` (the type of its `impl`). */
  | { readonly type: string }
  /** `expr?`: the `Ok` or `Some` type of `expr`'s `Result` or `Option`. */
  | { readonly try: RustType }
  /** `expr.name`: the type of field `name`. */
  | { readonly field: string; readonly of: RustType }
  /** `expr.name(...)`: the return type of that method. */
  | { readonly method: string; readonly of: RustType }
  /** `name(...)`: the return type of the function, or the tuple struct, that the name gives in the owner's scopes. */
  | { readonly call: string }
  /** `a::b::name(...)` or `Self::name(...)`: the return type of the function or method the path names. */
  | { readonly path: readonly string[] };

/** A name a Rust item's code uses, as its file shows it. */
export interface RustRef {
  /** The item index of the innermost `fn`, `const`, `static`, `type` or `macro_rules!` around the use. */
  readonly item: number;
  /** `bare`: a lone name; `path`: `a::b::name`; `method`: `.name(`; `macro`: `name!`. */
  readonly form: "bare" | "path" | "method" | "macro";
  readonly name: string;
  /** `path`: the segments before the name. */
  readonly path?: readonly string[];
  /** `bare`: not a call, and the item binds a local of that name, so it names only a type. */
  readonly bound?: true;
  /** `method`: what the text says about the receiver's type; absent when it says nothing. */
  readonly receiver?: RustType;
}

/** The names a Rust file declares at any depth and the names its code uses; the code graph resolves them (adr-0005). */
export interface RustNames {
  readonly language: "rust";
  readonly items: readonly RustItem[];
  readonly uses: readonly RustUse[];
  readonly refs: readonly RustRef[];
}

/** One parameter of a Swift `func`, `init` or `subscript`: its argument label (`_` for none), and how a call may leave it out. */
export interface SwiftParam {
  readonly label: string;
  /** It has a default value. */
  readonly optional?: true;
  /** Its type is a function, so a trailing closure can pass it. */
  readonly closure?: true;
}

/** A Swift declaration the reader found at any depth, outside function and property bodies for `let` and `var`. */
export interface SwiftItem {
  readonly kind: "func" | "init" | "deinit" | "subscript" | "class" | "struct" | "enum" | "actor" | "protocol" | "extension" | "typealias" | "var" | "let";
  /** Its name; an `extension`'s name is the extended type as written (`Foo.Bar`). */
  readonly name: string;
  /** The innermost declaration around it, or -1. */
  readonly parent: number;
  /** The SymbolRecord name this declaration's code counts for: its own record, else the innermost enclosing one; absent when none. */
  readonly symbol?: string;
  /** True for a `private` or `fileprivate` declaration, which only its own file reaches. */
  readonly hidden?: true;
  /** `func`, `init` and `subscript`: the parameters. */
  readonly params?: readonly SwiftParam[];
  /** A type or extension: the base names of the types in its inheritance clause. */
  readonly inherits?: readonly string[];
  /** The base name of the type a call of it returns: a `func`'s return type, with `Self` the type around it; for an `init`, the type around it. */
  readonly returns?: string;
  /** `var` and `let`: the base name of the type it states (`: T`) or constructs (`= T(...)`). */
  readonly property?: string;
}

/** What a Swift file's text says about the type of a receiver; the graph reads the type from the other files. */
export type SwiftType =
  /** A type as written: an annotation, a parameter's type, or `self`. */
  | { readonly type: string }
  /** A capitalised name, also `Name(...)`: a type when an indexed declaration has that name. */
  | { readonly named: string }
  /** `name(...)`: the return type of the method of the owner's type, else the free function, that the labels reach. */
  | { readonly call: string; readonly labels: readonly string[] }
  /** `expr.name(...)`: the return type of that method. */
  | { readonly method: string; readonly labels: readonly string[]; readonly of: SwiftType }
  /** `expr.name`, or a lone `name` that is a property of the owner's type: the type of that property. */
  | { readonly property: string; readonly of: SwiftType };

/** A name a Swift declaration's code uses, as its file shows it. */
export interface SwiftRef {
  /** The item index of the innermost `func`, `init`, `deinit`, `subscript`, `var` or `let` around the use. */
  readonly item: number;
  /** `bare`: `name(`; `member`: `.name(` or `.name {`; `type`: a capitalised name. */
  readonly form: "bare" | "member" | "type";
  readonly name: string;
  /** The argument labels of the call, `_` for an unlabelled one; absent when it is not a call. */
  readonly labels?: readonly string[];
  /** The call ends with a trailing closure. */
  readonly trailing?: true;
  /** `member`: what the text says about the receiver's type; absent when it says nothing, also for `.name(` with no receiver. */
  readonly receiver?: SwiftType;
}

/** The names a Swift file declares at any depth and the names its code uses; the code graph resolves them (adr-0005). */
export interface SwiftNames {
  readonly language: "swift";
  readonly items: readonly SwiftItem[];
  readonly refs: readonly SwiftRef[];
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
  /** Rust and Swift: the names the file declares at any depth and the names its code uses, which the code graph resolves; absent in other languages. */
  readonly names?: RustNames | SwiftNames;
}

export type LintRule =
  | "duplicate-owner"
  | "stale-premise"
  | "stale-verification"
  | "untagged-export"
  | "filler-topic"
  | "boundary-violation"
  | "missing-adr"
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
  /** Top-level symbols: the symbols lint, topics, report and stats read. */
  readonly symbols: readonly SymbolRecord[];
  /** Records with `member: true`: Rust and Swift declarations inside a container. The code graph and `memod history` read them; lint does not yet. */
  readonly members: readonly SymbolRecord[];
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
