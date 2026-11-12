/**
 * module: [[memod-swift-names]]
 * boundary: pure
 * imports: ./types.ts, ./line-reader.pure.ts
 * decided: Swift declarations at any depth come from the blanked code by keyword, modifiers and attributes, with no SwiftSyntax, because SwiftSyntax does not run in Node and every Swift declaration starts a line or follows a brace (adr-0005)
 * decided: the file keeps every name its code uses, also names no indexed file declares, because which names other files declare is known only when the graph is built (adr-0002)
 */
import { back, forward, isWord, type Member, type Scanned } from "./line-reader.pure.ts";
import type { SwiftItem, SwiftNames, SwiftParam, SwiftRef, SwiftType } from "./types.ts";

const KEYWORD = /\b(func|init|deinit|subscript|class|struct|enum|actor|protocol|extension|typealias|var|let)\b/g;
const MODIFIERS = new Set(
  "public open internal fileprivate private package final indirect nonisolated distributed static lazy weak unowned dynamic override mutating nonmutating consuming borrowing required convenience optional prefix postfix infix isolated class async".split(" "),
);
const TYPES = new Set(["class", "struct", "enum", "actor", "protocol", "extension"]);
const CALLABLE = new Set(["func", "init", "subscript"]);
/** Declarations whose code can use a name. */
const OWNERS = new Set(["func", "init", "deinit", "subscript", "var", "let"]);
/** Declarations the line reader records at the top level. */
const RECORDED = new Set(["func", "let", "var", "class", "struct", "enum", "actor", "protocol", "typealias"]);
const RESERVED = new Set(
  "if guard else switch case default for while repeat return throw try await in do catch where as is let var func init self Self super nil true false some any inout defer break continue fallthrough".split(" "),
);

/** One declaration as the scan finds it; positions index the blanked code. */
interface Item {
  readonly kind: string;
  readonly name: string;
  /** Its part of a member's name: its name, and for a `func`, `init` or `subscript` its argument labels, as `toggle(_:client:)`. */
  readonly label: string;
  /** The index of the name, or of the keyword for `init`, `deinit` and `subscript`. */
  readonly at: number;
  /** The index of the first token, attributes and modifiers included. */
  readonly start: number;
  /** The index of the body's `{`, or -1. */
  readonly open: number;
  /** The index after the declaration. */
  readonly end: number;
  /** `var` and `let`: the index of the first `{` of a computed body, an observer or a closure, or -1. */
  readonly inner: number;
  readonly parent: number;
  readonly exported: boolean;
  readonly params?: readonly SwiftParam[];
  readonly inherits?: readonly string[];
}

/** The base name of a type a declaration states: `some View?` is `View`, `A.B<C>` is `B`. */
function clean(type: string | undefined): string | undefined {
  if (type === undefined) return undefined;
  const t = type.trim().replace(/^(?:some|any|inout|@\w+)\s+/, "").replace(/[?!]+$/, "");
  const m = /^([A-Za-z_][\w.]*)/.exec(t);
  return m === null ? undefined : m[1]!.split(".").at(-1)!;
}

/** The parameters of a list between `from` and `to`: `(_ a: A, b c: B = x)` is `_` and an optional `b`. */
function paramsOf(code: string, partner: Int32Array, from: number, to: number): SwiftParam[] {
  const out: SwiftParam[] = [];
  let part = from;
  const flush = (end: number) => {
    const m = /^\s*(?:@\w+(?:\([^)]*\))?\s+)*([A-Za-z_]\w*|`[^`]+`)(?:\s+([A-Za-z_]\w*|`[^`]+`))?\s*:([\s\S]*)$/.exec(code.slice(part, end));
    if (m === null) return;
    const optional = /=/.test(m[3]!.replace(/->/g, ""));
    const closure = /->/.test(m[3]!);
    out.push({ label: m[1]!.replaceAll("`", ""), ...(optional ? { optional: true as const } : {}), ...(closure ? { closure: true as const } : {}) });
  };
  let angle = 0;
  for (let p = from; p < to; p++) {
    const c = code[p];
    if ((c === "(" || c === "[" || c === "{") && partner[p]! > p) p = partner[p]!;
    else if (c === "<") angle++;
    else if (c === ">" && code[p - 1] !== "-") angle = Math.max(0, angle - 1);
    else if (c === "," && angle === 0) (flush(p), (part = p + 1));
  }
  if (code.slice(from, to).trim() !== "") flush(to);
  return out;
}

/** The argument labels of a call whose `(` is at `open`: `f(1, b: 2)` is [`_`, `b`]. */
function argLabels(code: string, partner: Int32Array, open: number): string[] {
  const close = partner[open]!;
  if (close <= open) return [];
  if (code.slice(open + 1, close).trim() === "") return [];
  const labels: string[] = [];
  let part = open + 1;
  const flush = (end: number) => {
    const m = /^\s*([A-Za-z_]\w*)\s*:(?!:)/.exec(code.slice(part, end));
    labels.push(m === null ? "_" : m[1]!);
  };
  for (let p = open + 1; p < close; p++) {
    const c = code[p];
    if ((c === "(" || c === "[" || c === "{") && partner[p]! > p) p = partner[p]!;
    else if (c === ",") (flush(p), (part = p + 1));
  }
  flush(close);
  return labels;
}

/** The index where a declaration whose header ends at `from` ends, its body's `{`, and for `var` and `let` the first `{` inside it. */
function itemEnd(code: string, partner: Int32Array, from: number, kind: string, bodiless: boolean): { open: number; end: number; inner: number } {
  let inner = -1;
  const done = (open: number, end: number) => ({ open, end, inner });
  for (let p = from; p < code.length; p++) {
    const c = code[p];
    if (c === "(" || c === "[") {
      if (partner[p]! < p) return done(-1, p);
      p = partner[p]!;
    } else if (c === "{") {
      if (kind === "var" || kind === "let") {
        // A computed body, an observer or a closure: part of the declaration.
        if (inner < 0) inner = p;
        p = partner[p]!;
        continue;
      }
      if (bodiless) return done(-1, p);
      return done(p, Math.min(partner[p]! + 1, code.length));
    } else if (c === "}" || c === ";") return done(-1, p);
    else if (c === "\n") {
      // A declaration goes on over a line break only when the next line continues it.
      const next = forward(code, p);
      if (/^(?:->|throws\b|rethrows\b|async\b|where\b|[.=?:,&|+\-*/]|\{)/.test(code.slice(next, next + 9)) && !(bodiless && code[next] === "{")) continue;
      if ((TYPES.has(kind) || CALLABLE.has(kind)) && code[next] === "{" && !bodiless) continue;
      return done(-1, p);
    }
  }
  return done(-1, code.length);
}

/** Every declaration at any depth, outside function and property bodies for `var` and `let`, in source order. */
function scanItems(code: string, partner: Int32Array): Item[] {
  const items: Item[] = [];
  const stack: number[] = [];
  for (const m of code.matchAll(KEYWORD)) {
    const k = m.index;
    const kind = m[1]!;
    const before = code.charCodeAt(k - 1);
    if (before === 46 || before === 64 || before === 35 || before === 96 || before === 36) continue; // . @ # ` $
    const after = forward(code, k + kind.length);
    if (kind === "class" && /^(?:func|var|let|subscript|init|static|final|override|required|convenience)\b/.test(code.slice(after, after + 12))) continue;
    // Walk back over modifiers and attributes on the same line to the first token.
    let start = k;
    let j = k - 1;
    while (j >= 0 && (code[j] === " " || code[j] === "\t")) j--;
    for (;;) {
      if (j >= 0 && code[j] === ")" && partner[j]! >= 0 && partner[j]! < j) {
        const open = partner[j]!;
        let w = open - 1;
        const e = w;
        while (w >= 0 && isWord(code.charCodeAt(w))) w--;
        const word = code.slice(w + 1, e + 1);
        if (code[w] === "@" || MODIFIERS.has(word)) {
          start = code[w] === "@" ? w : w + 1;
          j = start - 1;
        } else break;
      } else if (j >= 0 && isWord(code.charCodeAt(j))) {
        let w = j;
        while (w > 0 && isWord(code.charCodeAt(w - 1))) w--;
        if (code[w - 1] === "@") start = w - 1;
        else if (MODIFIERS.has(code.slice(w, j + 1))) start = w;
        else break;
        j = start - 1;
      } else break;
      while (j >= 0 && (code[j] === " " || code[j] === "\t")) j--;
    }
    if (j >= 0 && !"\n{};".includes(code[j]!)) continue;
    // A declaration stays around `k` while `k` is inside its body, or inside the computed body of a `var` or `let`.
    const around = (item: Item) => item.end > k && ((item.open >= 0 && item.open < k) || (item.inner >= 0 && item.inner < k));
    while (stack.length > 0 && !around(items[stack.at(-1)!]!)) stack.pop();
    const parent = stack.at(-1) ?? -1;
    const container = parent < 0 ? undefined : items[parent]!;
    if ((kind === "var" || kind === "let") && container !== undefined && (OWNERS.has(container.kind) || container.kind === "deinit")) continue; // a local
    let name: string;
    let at = after;
    let headerEnd: number;
    if (kind === "init" || kind === "deinit" || kind === "subscript") {
      name = kind;
      at = k;
      headerEnd = k + kind.length;
      if (code[headerEnd] === "?" || code[headerEnd] === "!") headerEnd++;
    } else if (kind === "extension") {
      const t = /^[A-Za-z_][\w.]*/.exec(code.slice(after, after + 200));
      if (t === null) continue;
      name = t[0];
      headerEnd = after + t[0].length;
    } else {
      const t = /^(?:`[^`\n]+`|[A-Za-z_]\w*)/.exec(code.slice(after, after + 200));
      if (t === null) continue; // an operator or a pattern
      name = t[0].replaceAll("`", "");
      headerEnd = after + t[0].length;
    }
    const { open, end, inner } = itemEnd(code, partner, headerEnd, kind, container?.kind === "protocol");
    let label = name;
    let params: SwiftParam[] | undefined;
    if (CALLABLE.has(kind)) {
      let p = forward(code, headerEnd);
      if (code[p] === "<") {
        let depth = 0;
        for (; p < end; p++)
          if (code[p] === "<") depth++;
          else if (code[p] === ">" && code[p - 1] !== "-" && --depth === 0) break;
        p = forward(code, p + 1);
      }
      if (code[p] !== "(") continue;
      params = paramsOf(code, partner, p + 1, partner[p]!);
      label = `${name}(${params.map((l) => `${l.label}:`).join("")})`;
    }
    let inherits: string[] | undefined;
    if (TYPES.has(kind)) {
      // The inheritance clause: `: A, B<C> where ...` up to the body.
      const clause = /^\s*(?:<[^>]*>)?\s*:([^{]*?)(?:\bwhere\b|$)/.exec(code.slice(headerEnd, open < 0 ? end : open));
      if (clause !== null) inherits = clause[1]!.split(",").map((s) => s.trim().replace(/<[\s\S]*$/, "").split(".").at(-1)!).filter((s) => s !== "");
    }
    const exported = !/\b(?:private|fileprivate)\b/.test(code.slice(start, k));
    items.push({ kind, name, label, at, start, open, end, inner, parent, exported, ...(params === undefined ? {} : { params }), ...(inherits === undefined ? {} : { inherits }) });
    stack.push(items.length - 1);
  }
  return items;
}

/** The members of a Swift file, and the names its code declares and uses once the top-level records are known. */
export interface SwiftScan {
  readonly members: readonly Member[];
  /** `recorded`: the names of the file's top-level records. */
  readonly names: (recorded: ReadonlySet<string>) => SwiftNames;
}

/**
 * owns: [[memod-swift-names]]
 * pre: `scanned` is `scanBraces` of the file's source.
 * post: `members`: every `func`, `init`, `deinit`, `subscript`, `var`, `let`, `class`, `struct`, `enum`, `actor`, `protocol` and `typealias` in the body of a type, an `extension` or a protocol, and not in a function or property body; named with its containers joined by `.`, an extension by the type it extends as written, and a `func`, `init` or `subscript` with its argument labels: `RoomRepository.joinCall(_:)`, `Outer.Inner.init(id:)`.
 * post: a member is exported unless `private` or `fileprivate`; `protocol` and `typealias` members carry `typeOnly`.
 * post: `names(recorded)`: every declaration at any depth, outside function and property bodies for `let` and `var`, and the references of each declaration whose code can use a name (`func`, `init`, `deinit`, `subscript`, `var`, `let`), with the labels, trailing closure and receiver the text shows; a call of a name the declaration binds as a parameter or local is not a reference; equal references of one declaration are one.
 * post: never throws.
 */
export function scanSwift(scanned: Scanned): SwiftScan {
  const { code, partner } = scanned;
  const items = scanItems(code, partner);
  const qualified = items.map(() => undefined as string | undefined);
  items.forEach((item, i) => {
    if (item.parent < 0 || item.kind === "extension") return;
    const path: string[] = [item.label];
    for (let p = item.parent; p >= 0; p = items[p]!.parent) {
      if (!TYPES.has(items[p]!.kind)) return;
      path.unshift(items[p]!.name);
    }
    qualified[i] = path.join(".");
  });
  const members: Member[] = [];
  items.forEach((item, i) => {
    const symbol = qualified[i];
    if (symbol !== undefined) members.push({ symbol, start: item.start, exported: item.exported, typeOnly: item.kind === "protocol" || item.kind === "typealias" });
  });
  return { members, names: (recorded) => swiftNames(code, partner, items, qualified, recorded) };
}

function swiftNames(code: string, partner: Int32Array, items: readonly Item[], qualified: readonly (string | undefined)[], recorded: ReadonlySet<string>): SwiftNames {
  const selfOfType = (index: number) => items[index]!.name.split(".").at(-1)!;
  const selfOf = (index: number): string | undefined => {
    for (let p = items[index]!.parent; p >= 0; p = items[p]!.parent) if (TYPES.has(items[p]!.kind)) return selfOfType(p);
    return undefined;
  };
  const returnOf = (index: number): string | undefined => {
    const item = items[index]!;
    if (item.kind === "init") return item.parent >= 0 && TYPES.has(items[item.parent]!.kind) ? selfOfType(item.parent) : undefined;
    const open = code.indexOf("(", item.at);
    if (open < 0) return undefined;
    const m = /->\s*([^{]+)/.exec(code.slice(partner[open]! + 1, item.open < 0 ? item.end : item.open));
    const t = clean(m?.[1]?.replace(/\bwhere\b[\s\S]*$/, ""));
    if (t === "Self") return item.parent >= 0 && TYPES.has(items[item.parent]!.kind) ? selfOfType(item.parent) : undefined;
    return t;
  };
  const propertyOf = (index: number): string | undefined => {
    const item = items[index]!;
    const text = code.slice(item.at + item.name.length, item.end);
    const annotated = /^\s*:\s*([^={\n]+)/.exec(text);
    if (annotated !== null) return clean(annotated[1]);
    const init = /^\s*=\s*(?:try\s+|await\s+)*([A-Z][\w.]*)\s*[({]/.exec(text);
    return init === null ? undefined : clean(init[1]);
  };
  const symbols = items.map(() => undefined as string | undefined);
  items.forEach((item, i) => {
    const own = qualified[i] ?? (item.parent < 0 && RECORDED.has(item.kind) && recorded.has(item.name) ? item.name : undefined);
    symbols[i] = own ?? (item.parent < 0 ? undefined : symbols[item.parent]);
  });
  const out: SwiftItem[] = items.map((item, i) => {
    const returns = returnOf(i);
    const property = item.kind === "var" || item.kind === "let" ? propertyOf(i) : undefined;
    return {
      kind: item.kind as SwiftItem["kind"],
      name: item.name,
      parent: item.parent,
      ...(symbols[i] === undefined ? {} : { symbol: symbols[i] }),
      ...(item.exported ? {} : { hidden: true as const }),
      ...(item.params === undefined ? {} : { params: item.params }),
      ...(item.inherits === undefined ? {} : { inherits: item.inherits }),
      ...(returns === undefined ? {} : { returns }),
      ...(property === undefined ? {} : { property }),
    };
  });

  // The locals of an owner: each `let`/`var` with its annotation or the end of its initializer, and its parameters' types.
  type Local = { readonly at: number; readonly type?: string; readonly end?: number };
  const localCache = new Map<number, Map<string, Local[]>>();
  const localsOf = (owner: number): Map<string, Local[]> => {
    let locals = localCache.get(owner);
    if (locals !== undefined) return locals;
    locals = new Map();
    const add = (name: string, local: Local) => {
      const list = locals!.get(name);
      if (list === undefined) locals!.set(name, [local]);
      else list.push(local);
    };
    const item = items[owner]!;
    if (CALLABLE.has(item.kind)) {
      const open = code.indexOf("(", item.at);
      for (const m of code.slice(open + 1, Math.max(open + 1, partner[open]!)).matchAll(/(?:^|[,(])\s*(?:[A-Za-z_]\w*\s+)?([A-Za-z_]\w*)\s*:\s*([^,=)]+)/g))
        add(m[1]!, { at: -1, type: clean(m[2]) ?? "" });
    }
    // A declaration ends at its line's end or at a `;`: `let r = Room(); r.join(1)`.
    const LOCAL = /\b(?:let|var)\s+([A-Za-z_]\w*)\s*(?::\s*([^=\n{;]+?))?\s*(?:=\s*([^\n;]+?))?(?=[ \t]*(?:;|$))/gm;
    LOCAL.lastIndex = item.open < 0 ? item.at : item.open;
    for (let m = LOCAL.exec(code); m !== null && m.index < item.end; m = LOCAL.exec(code)) {
      if (m[2] !== undefined) add(m[1]!, { at: m.index, type: clean(m[2]) ?? "" });
      else if (m[3] !== undefined) add(m[1]!, { at: m.index, end: m.index + m[0].length - 1 });
      else add(m[1]!, { at: m.index, type: "" });
    }
    localCache.set(owner, locals);
    return locals;
  };
  /** What the text says about the type of the expression that ends at `end` in declaration `owner`; undefined when it says nothing. */
  const typeOf = (owner: number, end: number, depth: number): SwiftType | undefined => {
    let at = back(code, Math.min(end, code.length - 1));
    if (depth > 8 || at < 0) return undefined;
    while (code[at] === "?" || code[at] === "!") at = back(code, at - 1);
    if (at < 0) return undefined;
    const c = code[at]!;
    if (c === ")") {
      const open = partner[at]!;
      if (open < 0) return undefined;
      const e = back(code, open - 1);
      if (e < 0 || !isWord(code.charCodeAt(e))) return undefined;
      let w = e;
      while (w > 0 && isWord(code.charCodeAt(w - 1))) w--;
      const name = code.slice(w, e + 1);
      const labels = argLabels(code, partner, open);
      const q = back(code, w - 1);
      if (code[q] === "." && code[q - 1] !== ".") {
        const receiver = typeOf(owner, q - 1, depth + 1);
        return receiver === undefined ? undefined : { method: name, labels, of: receiver };
      }
      if (/^[A-Z]/.test(name)) return { named: name };
      return { call: name, labels };
    }
    if (!isWord(c.charCodeAt(0))) return undefined;
    let w = at;
    while (w > 0 && isWord(code.charCodeAt(w - 1))) w--;
    const name = code.slice(w, at + 1);
    let q = back(code, w - 1);
    if (code[q] === "?" || code[q] === "!") q = back(code, q - 1);
    if (code[q] === "." && code[q - 1] !== ".") {
      const receiver = typeOf(owner, q - 1, depth + 1);
      return receiver === undefined ? undefined : { property: name, of: receiver };
    }
    const self = selfOf(owner);
    if (name === "self") return self === undefined ? undefined : { type: self };
    if (/^[A-Z]/.test(name)) return { named: name };
    const local = localsOf(owner).get(name)?.filter((l) => l.at < w).at(-1);
    if (local !== undefined) {
      if (local.type !== undefined) return local.type === "" ? undefined : { type: local.type };
      return typeOf(owner, local.end!, depth + 1);
    }
    return self === undefined ? undefined : { property: name, of: { type: self } };
  };
  /** The parameter and local names of an owner, closure parameters included. */
  const boundCache = new Map<number, Set<string>>();
  const boundIn = (owner: number): Set<string> => {
    let names = boundCache.get(owner);
    if (names !== undefined) return names;
    names = new Set();
    const item = items[owner]!;
    if (item.params !== undefined) {
      const open = code.indexOf("(", item.at);
      for (const m of code.slice(open + 1, Math.max(open + 1, partner[open]!)).matchAll(/(?:^|[,(])\s*(?:[A-Za-z_]\w*\s+)?([A-Za-z_]\w*)\s*:/g)) names.add(m[1]!);
    }
    for (const m of code.slice(item.at, item.end).matchAll(/\b(?:let|var)\s+([A-Za-z_]\w*)|\{[ \t]*(?:\[[^\]\n]*\][ \t]*)?\(?([A-Za-z_][\w \t,]*?)\)?[ \t]+in\b/g)) {
      if (m[1] !== undefined) names.add(m[1]);
      else for (const n of m[2]!.split(",")) names.add(n.trim());
    }
    boundCache.set(owner, names);
    return names;
  };

  const refs: SwiftRef[] = [];
  const seen = new Set<string>();
  const add = (owner: number, form: SwiftRef["form"], name: string, labels: readonly string[] | undefined, trailing: boolean, receiver: SwiftType | undefined) => {
    const key = `${owner} ${form} ${name} ${labels?.join(":") ?? "-"} ${trailing ? 1 : 0} ${receiver === undefined ? "" : JSON.stringify(receiver)}`;
    if (seen.has(key)) return;
    seen.add(key);
    const ref: { -readonly [K in keyof SwiftRef]: SwiftRef[K] } = { item: owner, form, name };
    if (labels !== undefined) ref.labels = labels;
    if (trailing) ref.trailing = true;
    if (receiver !== undefined) ref.receiver = receiver;
    refs.push(ref);
  };
  const own = new Uint8Array(code.length);
  for (const item of items) own[item.at] = 1;
  const hint: number[] = [];
  let next = 0;
  const USE = /(?<![\w@#$`])[A-Za-z_]\w*(?=[ \t]*[({<.?!])/g;
  for (let m = USE.exec(code); m !== null; m = USE.exec(code)) {
    const i = m.index;
    const word = m[0];
    if (own[i] || RESERVED.has(word)) continue;
    while (next < items.length && items[next]!.start <= i) hint.push(next++);
    while (hint.length > 0 && items[hint.at(-1)!]!.end <= i) hint.pop();
    const owner = hint.at(-1) ?? -1;
    if (owner < 0 || !OWNERS.has(items[owner]!.kind)) continue;
    let after = forward(code, i + word.length);
    if ((code[after] === "?" || code[after] === "!") && code[after + 1] === "(") after++;
    const c = code[after];
    const call = c === "(";
    const trailing = c === "{" || (call && code[forward(code, partner[after]! + 1)] === "{");
    const labels = call ? argLabels(code, partner, after) : c === "{" ? [] : undefined;
    const p = back(code, i - 1);
    const dot = code[p] === "." && code[p - 1] !== ".";
    if (dot && (call || c === "{")) {
      let r = back(code, p - 1);
      if (code[r] === "?" || code[r] === "!") r = back(code, r - 1);
      const implicit = r < 0 || !(isWord(code.charCodeAt(r)) || code[r] === ")" || code[r] === "]");
      const receiver = implicit ? undefined : typeOf(owner, r, 0);
      add(owner, "member", word, labels, trailing, receiver);
    } else if (!dot && /^[A-Z]/.test(word)) add(owner, "type", word, labels, trailing, undefined);
    else if (!dot && call && !localsOf(owner).has(word) && !boundIn(owner).has(word)) add(owner, "bare", word, labels, trailing, undefined);
  }
  return { language: "swift", items: out, refs };
}
