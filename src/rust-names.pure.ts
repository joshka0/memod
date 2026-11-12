/**
 * module: [[memod-rust-names]]
 * boundary: pure
 * imports: ./types.ts, ./line-reader.pure.ts
 * decided: items at any depth come from the blanked code by keyword, modifiers and bracket pairs, with no parser, because the line reader already blanks literals and comments and every Rust item starts with a fixed keyword (adr-0005)
 * decided: the file keeps every name its code uses, also names no indexed file declares, because which names other files declare is known only when the graph is built (adr-0002)
 */
import { back, forward, isWord, type Member, type Scanned } from "./line-reader.pure.ts";
import type { RustItem, RustNames, RustRef, RustType, RustUse } from "./types.ts";

const KEYWORD = /\b(fn|impl|trait|mod|struct|enum|union|const|static|type|macro_rules)\b/g;
const MODIFIERS = new Set(["pub", "async", "unsafe", "const", "extern", "default", "safe", "auto"]);
/** Items whose code can use a name. */
const OWNERS = new Set(["fn", "const", "static", "type", "macro_rules"]);
/** Items the line reader records at the top level; inside a container they are members. */
const RECORDED = new Set(["fn", "struct", "enum", "union", "trait", "type", "const", "static", "macro_rules"]);
const TYPES = new Set(["struct", "enum", "union", "trait", "type"]);
const RESERVED = new Set(
  "as break const continue crate else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while async await dyn".split(" "),
);

/** One item as the scan finds it; positions index the blanked code. */
interface Item {
  readonly kind: string;
  readonly name: string;
  /** Its part of a member's name: the item's name; for an `impl`, `Type` or `<Type as Trait>` as written. */
  readonly label: string;
  /** The index of the name. */
  readonly at: number;
  /** The index of the first token, `pub` and qualifiers included. */
  readonly start: number;
  /** The index of the body's `{`, or -1. */
  readonly open: number;
  /** The index after the item. */
  readonly end: number;
  readonly parent: number;
  /** `impl`: the type's base name, `Foo` for `impl<T> a::Foo<T>`. */
  readonly self?: string;
  /** `impl Trait for Type`: the trait's base name. */
  readonly trait?: string;
  readonly exported: boolean;
}

function wordAt(code: string, at: number): [number, number] {
  let end = at;
  if (code.startsWith("r#", end)) end += 2;
  const from = end;
  while (end < code.length && isWord(code.charCodeAt(end))) end++;
  return [from, end];
}

/** A type's base name: `a::Foo<B>` is `Foo`; references, pointers, `dyn` and `impl` are skipped. */
function baseOf(type: string): string {
  const text = type.trim().replace(/^(?:&|\*const\b|\*mut\b|'\w+|mut\b|dyn\b|impl\b|\s)+/, "");
  return /^(?:[A-Za-z_]\w*::)*([A-Za-z_]\w*)/.exec(text)?.[1] ?? "";
}

/** Index of the `>` that closes the `<` at `open`, skipping `->` and bracket pairs; or -1. */
function angleEnd(code: string, partner: Int32Array, open: number, limit: number): number {
  let depth = 0;
  for (let p = open; p < limit; p++) {
    const c = code[p];
    if (c === "<") depth++;
    else if (c === ">" && code[p - 1] !== "-" && --depth === 0) return p;
    else if ((c === "(" || c === "[") && partner[p]! > p) p = partner[p]!;
    else if (c === "{" || c === ";") return -1;
  }
  return -1;
}

/** The end of the item whose header ends at `from`: its body's `{` and the index after its `}`, or after its `;`. */
function itemEnd(code: string, partner: Int32Array, from: number, kind: string): { open: number; end: number } {
  for (let p = from; p < code.length; p++) {
    const c = code[p];
    if (c === "(" || c === "[") p = partner[p]!;
    else if (c === "{") {
      if (kind === "const" || kind === "static" || kind === "type") p = partner[p]!;
      else return { open: p, end: Math.min(partner[p]! + 1, code.length) };
    } else if (c === ";") return { open: -1, end: p + 1 };
    else if (c === "}") return { open: -1, end: p };
  }
  return { open: -1, end: code.length };
}

/** The paths one `use` tree brings in: `a::{b, c as d, e::*}`; `_` aliases bring in no name. */
function useEntries(tree: string, prefix: readonly string[], scope: number, out: RustUse[]): void {
  const text = tree.replace(/\s+/g, " ").trim();
  const open = text.indexOf("{");
  const split = (s: string) => s.split("::").map((x) => x.trim()).filter((x) => x !== "");
  if (open < 0) {
    const alias = / as (\w+)$/.exec(text);
    const path = [...prefix, ...split(alias === null ? text : text.slice(0, alias.index))];
    const last = path.at(-1);
    if (last === undefined) return;
    if (last === "*") out.push({ scope, path: path.slice(0, -1), name: "*" });
    else if (last === "self") path.length > 1 && out.push({ scope, path: path.slice(0, -1), name: alias?.[1] ?? path.at(-2)! });
    else if (alias?.[1] !== "_") out.push({ scope, path, name: alias?.[1] ?? last });
    return;
  }
  const head = [...prefix, ...split(text.slice(0, open))];
  let depth = 0;
  let from = open + 1;
  for (let i = open + 1; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}" && depth-- === 0) {
      useEntries(text.slice(from, i), head, scope, out);
      return;
    } else if (text[i] === "," && depth === 0) {
      useEntries(text.slice(from, i), head, scope, out);
      from = i + 1;
    }
  }
  useEntries(text.slice(from), head, scope, out);
}

/** Every item at any depth, outside macro bodies, in source order. */
function scanItems(code: string, partner: Int32Array): Item[] {
  // Inside a macro invocation's or a `macro_rules!` body, tokens are not items.
  const bodies: [number, number][] = [];
  for (let bang = code.indexOf("!"); bang >= 0; bang = code.indexOf("!", bang + 1)) {
    if (!isWord(code.charCodeAt(bang - 1))) continue;
    const open = forward(code, bang + 1);
    const c = code[open];
    if (c === "(" || c === "{" || c === "[") bodies.push([open, partner[open]!]);
  }
  // Keywords come in source order, so one cursor and a stack of the bodies around it answer "inside a macro?".
  let nextBody = 0;
  const around: number[] = [];
  const opaque = (at: number): boolean => {
    while (nextBody < bodies.length && bodies[nextBody]![0] < at) around.push(bodies[nextBody++]![1]);
    while (around.length > 0 && around.at(-1)! <= at) around.pop();
    return around.some((end) => end > at);
  };

  const items: Item[] = [];
  const stack: number[] = [];
  for (const m of code.matchAll(KEYWORD)) {
    const k = m.index;
    const kind = m[1]!;
    const before = code.charCodeAt(k - 1);
    if (before === 36 || before === 39 || before === 35 || before === 46 || opaque(k)) continue; // $ ' # .
    // Walk back over qualifiers and `pub(...)` to the item's first token.
    let start = k;
    let j = back(code, k - 1);
    for (;;) {
      if (j >= 0 && code[j] === ")") {
        const open = partner[j]!;
        const w = back(code, open - 1);
        if (open < 0 || code.slice(w - 2, w + 1) !== "pub") break;
        start = w - 2;
        j = back(code, w - 3);
      } else if (j >= 0 && isWord(code.charCodeAt(j))) {
        let w = j;
        while (w > 0 && isWord(code.charCodeAt(w - 1))) w--;
        if (!MODIFIERS.has(code.slice(w, j + 1))) break;
        start = w;
        j = back(code, w - 1);
      } else break;
    }
    if (j >= 0 && !"{};]".includes(code[j]!)) continue;
    let at = forward(code, k + kind.length);
    if (kind === "macro_rules") {
      if (code[at] !== "!") continue;
      at = forward(code, at + 1);
    }
    if (kind === "const") {
      const [, e] = wordAt(code, at);
      const next = code.slice(at, e);
      if (code[at] === "{" || ["fn", "unsafe", "async", "extern"].includes(next)) continue;
    }
    let name: string;
    let label: string;
    let self: string | undefined;
    let trait: string | undefined;
    let headerEnd: number;
    if (kind === "impl") {
      if (code[at] === "<") {
        const close = angleEnd(code, partner, at, code.length);
        if (close < 0) continue;
        at = forward(code, close + 1);
      }
      // The header runs to the body or to `where`; ` for ` outside angle brackets splits trait from type.
      let depth = 0;
      let split = -1;
      let p = at;
      for (; p < code.length; p++) {
        const c = code[p];
        if (c === "<") depth++;
        else if (c === ">" && code[p - 1] !== "-") depth = Math.max(0, depth - 1);
        else if ((c === "(" || c === "[") && partner[p]! > p) p = partner[p]!;
        else if (c === "{" || c === ";" || c === "}") break;
        else if (depth === 0 && isWord(code.charCodeAt(p)) && !isWord(code.charCodeAt(p - 1))) {
          const [, e] = wordAt(code, p);
          const word = code.slice(p, e);
          if (word === "where") break;
          if (word === "for" && split < 0 && p > at) split = p;
          p = e - 1;
        }
      }
      headerEnd = p;
      const flat = (s: string) => s.replace(/\s+/g, " ").trim();
      const typeText = flat(code.slice(split < 0 ? at : split + 3, p));
      const traitText = split < 0 ? undefined : flat(code.slice(at, split));
      if (typeText === "") continue;
      label = traitText === undefined ? typeText : `<${typeText} as ${traitText}>`;
      self = baseOf(typeText) || undefined;
      trait = traitText === undefined ? undefined : baseOf(traitText.replace(/^!/, "")) || undefined;
      name = self ?? typeText;
    } else {
      const [from, e] = wordAt(code, at);
      if (e === from) continue;
      name = code.slice(from, e);
      at = from;
      label = name;
      headerEnd = e;
      if (kind === "union" && !/^\s*[{<]/.test(code.slice(e, e + 8))) continue;
      if (kind === "const" && name === "_") continue;
    }
    const { open, end } = itemEnd(code, partner, headerEnd, kind);
    while (stack.length > 0 && (items[stack.at(-1)!]!.end <= k || items[stack.at(-1)!]!.open < 0 || items[stack.at(-1)!]!.open > k)) stack.pop();
    const parent = stack.at(-1) ?? -1;
    const container = parent < 0 ? undefined : items[parent]!;
    if (container?.kind === "macro_rules") continue;
    const exported = /^pub\b/.test(code.slice(start, k)) || container?.trait !== undefined || container?.kind === "trait";
    items.push({ kind, name, label, at, start, open, end, parent, exported, ...(self === undefined ? {} : { self }), ...(trait === undefined ? {} : { trait }) });
    stack.push(items.length - 1);
  }
  return items;
}

/** The ranges of `use` statements and attributes, where names are imports or metadata, not uses. */
function skipped(code: string, partner: Int32Array): Uint8Array {
  const skip = new Uint8Array(code.length);
  for (const m of code.matchAll(/(?<![A-Za-z0-9_#])use\s+[^;]+;/g)) skip.fill(1, m.index, m.index + m[0].length);
  for (const m of code.matchAll(/#!?\[/g)) {
    const open = m.index + m[0].length - 1;
    skip.fill(1, m.index, Math.min(partner[open]! + 1, code.length));
  }
  return skip;
}

/** `name: Type` pairs separated by commas at bracket depth 0 between `from` and `to`. */
function typedNames(code: string, partner: Int32Array, from: number, to: number): [string, string][] {
  const out: [string, string][] = [];
  let part = from;
  let angle = 0;
  const flush = (end: number) => {
    const m = /^\s*(?:pub(?:\s*\([^)]*\))?\s+)?(?:mut\s+)?([a-z_]\w*)\s*:(?!:)([\s\S]*)$/.exec(code.slice(part, end));
    if (m !== null) out.push([m[1]!, m[2]!.trim()]);
  };
  for (let p = from; p < to; p++) {
    const c = code[p];
    if ((c === "(" || c === "[" || c === "{") && partner[p]! > p) p = partner[p]!;
    else if (c === "<") angle++;
    else if (c === ">" && code[p - 1] !== "-") angle = Math.max(0, angle - 1);
    else if (c === "," && angle === 0) {
      flush(p);
      part = p + 1;
    }
  }
  flush(to);
  return out;
}

/** The members of a Rust file, and the names its code declares and uses once the top-level records are known. */
export interface RustScan {
  readonly members: readonly Member[];
  /** `recorded`: the names of the file's top-level records. */
  readonly names: (recorded: ReadonlySet<string>) => RustNames;
}

/**
 * owns: [[memod-rust-names]]
 * pre: `scanned` is `scanBraces` of the file's source.
 * post: `members`: every `fn`, `struct`, `enum`, `union`, `trait`, `type`, `const`, `static` and `macro_rules!` inside an `impl`, a `trait`, an inline `mod` or an `extern` block, and not in the body of a function or another item; named with its containers, outermost first, joined by `::`: an inline module by its name, an inherent `impl` by its type as written (`Wrapper<T>::new`), a trait `impl` as `<Type as Trait>` (`<Config as Default>::default`), a trait by its name (`Store::get`); an `extern` block adds nothing (`ffi::ghostty_new`, or `ghostty_new` at the top level).
 * post: a member is exported when it is `pub`, or belongs to a trait or a trait `impl`; `struct`, `enum`, `union`, `trait` and `type` members carry `typeOnly`.
 * post: `names(recorded)`: every item at any depth outside macro bodies, the `use` entries of each module and function body, and the references of each item whose code can use a name (`fn`, `const`, `static`, `type`, `macro_rules!`), each with the form, path (`$crate::` read as `crate::`) and receiver the text shows; equal references of one item are one.
 * post: never throws.
 */
export function scanRust(scanned: Scanned): RustScan {
  const { code, partner } = scanned;
  const items = scanItems(code, partner);
  // A member's name: its containers' labels and its own name; undefined for an item in a body, or a top-level item.
  // An item of an `extern` block belongs to the module around the block, and the line reader does not record it.
  const inExtern = (at: number): boolean => {
    const d = scanned.depth[at]!;
    for (let p = at - 1; p >= 0 && d > 0; p--) if (code[p] === "{" && scanned.depth[p] === d - 1) return /\bextern\s*$/.test(code.slice(Math.max(0, p - 64), p));
    return false;
  };
  const qualified = items.map(() => undefined as string | undefined);
  items.forEach((item, i) => {
    if (!RECORDED.has(item.kind)) return;
    if (item.parent < 0) {
      if (scanned.depth[item.start]! > 0 && inExtern(item.start)) qualified[i] = item.label;
      return;
    }
    const path: string[] = [item.label];
    for (let p = item.parent; p >= 0; p = items[p]!.parent) {
      const c = items[p]!;
      if (c.kind !== "impl" && c.kind !== "trait" && !(c.kind === "mod" && c.open >= 0)) return;
      path.unshift(c.label);
    }
    qualified[i] = path.join("::");
  });
  const members: Member[] = [];
  items.forEach((item, i) => {
    const symbol = qualified[i];
    if (symbol !== undefined) members.push({ symbol, start: item.start, exported: item.exported, typeOnly: TYPES.has(item.kind) });
  });
  return { members, names: (recorded) => rustNames(code, partner, items, qualified, recorded) };
}

function rustNames(code: string, partner: Int32Array, items: readonly Item[], qualified: readonly (string | undefined)[], recorded: ReadonlySet<string>): RustNames {
  const selfOf = (index: number): string | undefined => {
    for (let p = items[index]!.parent; p >= 0; p = items[p]!.parent) {
      const item = items[p]!;
      if (item.kind === "impl") return item.self;
      if (item.kind === "trait") return item.name;
    }
    return undefined;
  };
  const returnOf = (index: number): string | undefined => {
    const item = items[index]!;
    const open = code.indexOf("(", item.at);
    const stop = item.open < 0 ? item.end : item.open;
    if (open < 0 || open > stop) return undefined;
    const m = /^\s*->([\s\S]*?)(?:\bwhere\b[\s\S]*)?;?\s*$/.exec(code.slice(partner[open]! + 1, stop));
    if (m === null) return undefined;
    const self = selfOf(index);
    const text = m[1]!.trim();
    return self === undefined ? text : text.replace(/\bSelf\b/g, self);
  };
  // The record each item's code counts for: its own, else the innermost enclosing one.
  const symbols = items.map(() => undefined as string | undefined);
  items.forEach((item, i) => {
    const own = qualified[i] ?? (item.parent < 0 && RECORDED.has(item.kind) && recorded.has(item.name) ? item.name : undefined);
    symbols[i] = own ?? (item.parent < 0 ? undefined : symbols[item.parent]);
  });
  const out: RustItem[] = items.map((item, i) => {
    const fields = item.kind === "struct" && item.open >= 0 ? typedNames(code, partner, item.open + 1, item.end - 1) : [];
    const returns = item.kind === "fn" ? returnOf(i) : undefined;
    return {
      kind: item.kind as RustItem["kind"],
      name: item.name,
      parent: item.parent,
      ...(item.open >= 0 ? { body: true as const } : {}),
      ...(symbols[i] === undefined ? {} : { symbol: symbols[i] }),
      ...(item.kind === "impl" && item.self === undefined ? { unnamed: true as const } : {}),
      ...(item.trait === undefined ? {} : { trait: item.trait }),
      ...(returns === undefined ? {} : { returns }),
      ...(fields.length === 0 ? {} : { fields }),
    };
  });

  // Innermost item at an index, by a walk in source order.
  const innermost = (at: number, hint: number[]): number => {
    while (hint.length > 0 && items[hint.at(-1)!]!.end <= at) hint.pop();
    return hint.at(-1) ?? -1;
  };
  const uses: RustUse[] = [];
  {
    const hint: number[] = [];
    let next = 0;
    for (const m of code.matchAll(/(?<![A-Za-z0-9_#])use\s+([^;]+);/g)) {
      while (next < items.length && items[next]!.start <= m.index) hint.push(next++);
      let scope = -1;
      for (let p = innermost(m.index, hint); p >= 0; p = items[p]!.parent) {
        const item = items[p]!;
        if ((item.kind === "fn" || item.kind === "mod") && item.open >= 0) {
          scope = p;
          break;
        }
      }
      useEntries(m[1]!, [], scope, uses);
    }
  }

  // Locals of an owner: parameters with their types, `let` bindings with their type or the end of their initializer.
  type Local = { readonly at: number; readonly type?: string; readonly end?: number };
  const localCache = new Map<number, Map<string, Local[]>>();
  const localsOf = (index: number): Map<string, Local[]> => {
    let locals = localCache.get(index);
    if (locals !== undefined) return locals;
    locals = new Map();
    const add = (name: string, local: Local) => {
      const list = locals!.get(name);
      if (list === undefined) locals!.set(name, [local]);
      else list.push(local);
    };
    const item = items[index]!;
    if (item.kind === "fn") {
      const open = code.indexOf("(", item.at);
      if (open >= 0 && open < (item.open < 0 ? item.end : item.open)) for (const [name, t] of typedNames(code, partner, open + 1, partner[open]!)) add(name, { at: -1, type: t });
    }
    const LET = /\blet\s+(?:mut\s+)?([a-z_]\w*)\s*(?::([^=;]+?))?\s*(=|;)/g;
    LET.lastIndex = item.open < 0 ? item.start : item.open;
    for (let m = LET.exec(code); m !== null && m.index < item.end; m = LET.exec(code)) {
      if (m[2] !== undefined) add(m[1]!, { at: m.index, type: m[2].trim() });
      else if (m[3] === "=") {
        let p = m.index + m[0].length;
        for (; p < item.end; p++) {
          const c = code[p];
          if ((c === "(" || c === "[" || c === "{") && partner[p]! > p) p = partner[p]!;
          else if (c === ";" || c === "}" || (c === "e" && code.startsWith("else", p) && !isWord(code.charCodeAt(p - 1)) && !isWord(code.charCodeAt(p + 4)))) break;
        }
        add(m[1]!, { at: m.index, end: p - 1 });
      }
    }
    localCache.set(index, locals);
    return locals;
  };
  /** What the text says about the type of the expression that ends at `end` in item `owner`; undefined when it says nothing. */
  const typeOf = (owner: number, end: number, depth: number): RustType | undefined => {
    const at = back(code, Math.min(end, code.length - 1));
    if (depth > 8 || at < 0) return undefined;
    const c = code[at]!;
    if (c === "?") {
      const t = typeOf(owner, at - 1, depth + 1);
      return t === undefined ? undefined : { try: t };
    }
    if (c === ")") {
      const open = partner[at]!;
      const nameEnd = back(code, open - 1);
      if (open < 0 || nameEnd < 0 || !isWord(code.charCodeAt(nameEnd))) return undefined;
      let w = nameEnd;
      while (w > 0 && isWord(code.charCodeAt(w - 1))) w--;
      const name = code.slice(w, nameEnd + 1);
      const q = back(code, w - 1);
      if (code[q] === "." && code[q - 1] !== ".") {
        const receiver = typeOf(owner, q - 1, depth + 1);
        return receiver === undefined ? undefined : { method: name, of: receiver };
      }
      if (code[q] === ":" && code[q - 1] === ":") {
        const segments = [name];
        for (let k = back(code, q - 2); k >= 0 && isWord(code.charCodeAt(k)); ) {
          let s = k;
          while (s > 0 && isWord(code.charCodeAt(s - 1))) s--;
          segments.unshift(code.slice(s, k + 1));
          const r = back(code, s - 1);
          if (code[r] !== ":" || code[r - 1] !== ":") break;
          k = back(code, r - 2);
        }
        return { path: segments };
      }
      return { call: name };
    }
    if (!isWord(c.charCodeAt(0))) return undefined;
    let w = at;
    while (w > 0 && isWord(code.charCodeAt(w - 1))) w--;
    const name = code.slice(w, at + 1);
    const q = back(code, w - 1);
    if (code[q] === "." && code[q - 1] !== ".") {
      const receiver = typeOf(owner, q - 1, depth + 1);
      if (name === "await" || receiver === undefined) return receiver;
      return /^\d/.test(name) ? undefined : { field: name, of: receiver };
    }
    if (code[q] === ":") return undefined;
    if (name === "self") {
      const self = selfOf(owner);
      return self === undefined ? undefined : { type: self };
    }
    const local = localsOf(owner).get(name)?.filter((l) => l.at < w).at(-1);
    if (local === undefined) return undefined;
    if (local.type !== undefined) return { type: local.type };
    return typeOf(owner, local.end!, depth + 1);
  };
  /**
   * True when item `index` binds `name` as a local: after `let`, `for`, `mut` or `ref`, before a single `:`, after `|`, alone in `( )`
   * before `,` or `)`, or after `,` before `)` or `|`.
   */
  const boundCache = new Map<string, boolean>();
  const binds = (index: number, name: string): boolean => {
    const key = `${index}\0${name}`;
    const cached = boundCache.get(key);
    if (cached !== undefined) return cached;
    const item = items[index]!;
    let bound = false;
    for (let at = code.indexOf(name, item.at); !bound && at >= 0 && at < item.end; at = code.indexOf(name, at + 1)) {
      const end = at + name.length;
      if (isWord(code.charCodeAt(at - 1)) || isWord(code.charCodeAt(end))) continue;
      const p = back(code, at - 1);
      const q = forward(code, end);
      let w = p;
      while (w > 0 && isWord(code.charCodeAt(w - 1))) w--;
      const before = p < at - 1 ? code.slice(w, p + 1) : "";
      bound =
        before === "let" || before === "for" || before === "mut" || before === "ref" ||
        (code[q] === ":" && code[q + 1] !== ":") ||
        code[p] === "|" ||
        (code[p] === "(" && (code[q] === "," || code[q] === ")")) ||
        (code[p] === "," && (code[q] === ")" || code[q] === "|"));
    }
    boundCache.set(key, bound);
    return bound;
  };

  const refs: RustRef[] = [];
  const seen = new Set<string>();
  /** True the first time `key` comes; equal references of one item are stored once. */
  const first = (key: string) => !seen.has(key) && seen.add(key) !== undefined;
  const skip = skipped(code, partner);
  for (const item of items) skip[item.at] = 1; // a declaration's own name
  const hint: number[] = [];
  let next = 0;
  // A name followed by `(`, `!` or `::`, a capitalised name followed by `{` or `<`, or a lone argument such as `f` in `map(f)`.
  const USE = /\b[A-Za-z_]\w*\b(?=\s*(?:[(!]|::))|\b[A-Z]\w*\b(?=\s*[{<])|\b[a-z_]\w*\b(?=\s*[),])/g;
  for (let m = USE.exec(code); m !== null; m = USE.exec(code)) {
    const i = m.index;
    if (skip[i]) continue;
    // A lowercase name before `)` or `,` is a use only as a lone argument, after `(` or `,`.
    const follows = code[forward(code, i + m[0].length)];
    const before = code[back(code, i - 1)];
    if ((follows === ")" || follows === ",") && before !== "(" && before !== ",") continue;
    while (next < items.length && items[next]!.start <= i) hint.push(next++);
    const prev = code.charCodeAt(i - 1);
    // `$crate` is the macro's own crate: its path reads as `crate::`; another `$x` is a macro variable.
    if (prev === 39 || (prev === 36 && m[0] !== "crate") || (prev === 35 && code[i - 2] === "r") || (prev >= 48 && prev <= 57)) continue; // 'a $x r#x 1u8
    const owner = innermost(i, hint);
    if (owner < 0 || !OWNERS.has(items[owner]!.kind)) continue; // a use outside an owning item is not owned
    // A path `a::b::name`: read it whole, from its first segment.
    const segments = [m[0]];
    let end = i + m[0].length;
    for (;;) {
      let p = forward(code, end);
      if (!code.startsWith("::", p)) break;
      p = forward(code, p + 2);
      if (code[p] === "<") {
        const close = angleEnd(code, partner, p, code.length);
        if (close < 0) break;
        p = forward(code, close + 1);
        if (!code.startsWith("::", p)) break;
        p = forward(code, p + 2);
      }
      const [from, e] = wordAt(code, p);
      if (e === from) break;
      segments.push(code.slice(from, e));
      end = e;
    }
    USE.lastIndex = end;
    const word = segments.at(-1)!;
    let after = forward(code, end);
    if (code.startsWith("::<", after)) {
      const close = angleEnd(code, partner, after + 2, code.length);
      if (close > 0) after = forward(code, close + 1);
    }
    const call = code[after] === "(";
    const p = back(code, i - 1);
    if (code[after] === "!" && code[after + 1] !== "=") {
      if (segments.length === 1 && first(`${owner}!${word}`)) refs.push({ item: owner, form: "macro", name: word });
      continue;
    }
    if (segments.length > 1) {
      const path = segments.slice(0, -1);
      if (first(`${owner}:${segments.join("::")}`)) refs.push({ item: owner, form: "path", name: word, path });
      continue;
    }
    if (code[p] === "." && code[p - 1] !== ".") {
      if (!call) continue; // a field
      const receiver = typeOf(owner, back(code, p - 1), 0);
      if (!first(`${owner}.${word}.${receiver === undefined ? "" : JSON.stringify(receiver)}`)) continue;
      const ref: { -readonly [K in keyof RustRef]: RustRef[K] } = { item: owner, form: "method", name: word };
      if (receiver !== undefined) ref.receiver = receiver;
      refs.push(ref);
      continue;
    }
    if (RESERVED.has(word)) continue;
    // A field label in a struct literal or pattern: `{ name: value`, `, name: value`.
    if (code[after] === ":" && code[after + 1] !== ":" && (code[p] === "{" || code[p] === ",")) continue;
    // Only a lowercase name can be bound as a local.
    const bound = !call && !/^[A-Z]/.test(word) && binds(owner, word);
    if (!first(`${owner} ${word}${bound ? " bound" : ""}`)) continue;
    refs.push(bound ? { item: owner, form: "bare", name: word, bound: true } : { item: owner, form: "bare", name: word });
  }
  return { language: "rust", items: out, uses, refs };
}
