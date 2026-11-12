/**
 * module: [[memod-rust-resolution]]
 * boundary: pure
 * imports: ./types.ts
 * decided: Rust names resolve when the graph is built, from every file's `names`, because a file's records must never depend on another file (adr-0002, adr-0005)
 */
import type { FileRecord, RustNames, RustRef, RustType, RustUse, SymbolId } from "./types.ts";

const OWNERS = new Set(["fn", "const", "static", "type", "macro_rules"]);
const TYPES = new Set(["struct", "enum", "union", "trait", "type"]);
/** Wrappers that pass method calls through to the type inside them. */
const TRANSPARENT = new Set(["Arc", "Rc", "Box", "Cow"]);

/** A type's base name and its generic arguments: `a::Foo<B, C<D>>` is `Foo`, [`B`, `C<D>`]. */
function parts(type: string): { base: string; args: string[] } {
  const text = type.trim().replace(/^(?:&|\*const\b|\*mut\b|'\w+|mut\b|dyn\b|impl\b|\s)+/, "");
  const m = /^(?:[A-Za-z_]\w*::)*([A-Za-z_]\w*)\s*(?:<([\s\S]*)>)?/.exec(text);
  if (m === null) return { base: "", args: [] };
  const args: string[] = [];
  if (m[2] !== undefined) {
    let depth = 0;
    let from = 0;
    const inner = m[2];
    for (let i = 0; i < inner.length; i++) {
      const c = inner[i];
      if (c === "<" || c === "(" || c === "[") depth++;
      else if ((c === ">" && inner[i - 1] !== "-") || c === ")" || c === "]") depth--;
      else if (c === "," && depth === 0) (args.push(inner.slice(from, i).trim()), (from = i + 1));
    }
    args.push(inner.slice(from).trim());
  }
  return { base: m[1]!, args };
}

/** The type a value of `type` passes method calls to: `Arc<Mutex<T>>` is `Mutex<T>`. */
function deref(type: string): string {
  let t = type;
  for (let n = 0; n < 8; n++) {
    const { base, args } = parts(t);
    if (!TRANSPARENT.has(base) || args[0] === undefined) return t;
    t = args[0];
  }
  return t;
}

/** The directory a file's `mod x;` children live in. */
function childDir(file: string): string {
  const slash = file.lastIndexOf("/");
  const dir = file.slice(0, slash + 1);
  const stem = file.slice(slash + 1).replace(/\.rs$/, "");
  const root = ["mod", "lib", "main", "build"].includes(stem) || /(^|\/)(tests|examples|benches|bin)\/$/.test(dir);
  return root ? dir : `${dir}${stem}/`;
}

/** One file with the scopes its items derive. */
interface File {
  readonly file: string;
  readonly names: RustNames;
  /** For each item, the scope its name is declared in (`<file>#<mods>` or `<file>@<fn index>`), or undefined for an associated item. */
  readonly scopes: readonly (string | undefined)[];
  /** For each owner item, its scope chain, innermost first, ending at its module. */
  readonly chains: readonly (readonly string[] | undefined)[];
  /** For each item that is a module with a body, its module id. */
  readonly modules: ReadonlyMap<number, string>;
  /** For each function body scope (`<file>@<index>`), the module it is in. */
  readonly bodies: ReadonlyMap<string, string>;
}

function prepare(file: string, names: RustNames): File {
  const items = names.items;
  const modules = new Map<number, string>();
  const modulePath = (i: number): string[] => {
    const path: string[] = [];
    for (let p = i; p >= 0; p = items[p]!.parent) if (items[p]!.kind === "mod") path.unshift(items[p]!.name);
    return path;
  };
  items.forEach((item, i) => item.kind === "mod" && item.body === true && modules.set(i, `${file}#${modulePath(i).join("::")}`));
  const scopeOf = (i: number): string | undefined => {
    for (let p = i; p >= 0; p = items[p]!.parent) {
      const item = items[p]!;
      if (item.kind === "fn" && item.body === true && p !== i) return `${file}@${p}`;
      if (item.kind === "mod" && item.body === true && p !== i) return modules.get(p);
      if ((item.kind === "impl" || item.kind === "trait") && p !== i) return undefined;
    }
    return `${file}#`;
  };
  const chainOf = (i: number): string[] => {
    const chain: string[] = [];
    for (let p = i; p >= 0; p = items[p]!.parent) {
      const item = items[p]!;
      if (item.kind === "fn" && item.body === true) chain.push(`${file}@${p}`);
      if (item.kind === "mod" && item.body === true) return [...chain, modules.get(p)!];
    }
    return [...chain, `${file}#`];
  };
  const chains = items.map((item, i) => (OWNERS.has(item.kind) ? chainOf(i) : undefined));
  const bodies = new Map<string, string>();
  items.forEach((item, i) => item.kind === "fn" && item.body === true && bodies.set(`${file}@${i}`, chains[i]!.at(-1)!));
  return { file, names, scopes: items.map((_, i) => scopeOf(i)), chains, modules, bodies };
}

interface Ref {
  readonly file: File;
  readonly index: number;
}

/**
 * owns: [[memod-rust-resolution]]
 * post: one pair per owner and target symbol: `from` is the symbol whose code holds a reference, `to` the symbol that declares the item it names; an item inside a function body counts for that function; a pair of one symbol with itself is dropped.
 * post: a reference is read only when one of its names (the name or a path segment) is the name of an item or of a `use` entry of some file, so an alias (`use a::get as fetch`) is read.
 * post: lookup follows Rust's scoping as far as the text shows it: the enclosing `fn` bodies, then the module, then its `use` entries (aliases, globs, re-exports) through `crate::`, `self::`, `super::`, crate names (`<crate>/src/lib.rs`) and `mod x;` files (`x.rs`, `x/mod.rs`).
 * post: `self.x()`, `Self::x` and `Type::x` go to that type's methods: inherent first, then trait impls, then trait defaults; `Type::x` also gives an edge to the type.
 * post: `v.x()` goes to the methods of `v`'s type when the text states it: a parameter, an annotated `let`, a `let` initializer whose type follows (a call's return type, `?` and `unwrap` on `Option` and `Result`, `lock`, `read`, `write`, `borrow` and `clone`, through `Arc`, `Rc`, `Box` and `Cow`), or a struct field.
 * post: a receiver whose stated type is a trait (`&dyn T`, `Box<dyn T>`, `impl T`) goes to the trait's declaration of the method, never to an implementation.
 * post: a method call whose receiver's type is unknown goes to the only method of that name, unless some call of that name has a receiver of a type no indexed file declares.
 * post: a lone name that is not a call, and that its item also binds as a local, names only a type.
 * post: a name left with several candidates gives no pair.
 * post: the result does not depend on the order of `files`.
 * decided: an ambiguous name gives no edge over an edge to each candidate because a wrong edge misleads a reader more than a missing one
 * decided: a type the text does not state (inferred types, the implementation a trait call dispatches to, a generic parameter's bounds, overloads by argument types, macro expansions, `#[cfg]`, `#[path]`) gives no edge because only a compiler knows it, and memod reads Rust with no compiler (adr-0005)
 */
export function rustUses(records: readonly FileRecord[]): readonly (readonly [SymbolId, SymbolId])[] {
  const files: File[] = [];
  for (const r of records) if (r.names?.language === "rust") files.push(prepare(r.file, r.names));
  files.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  const byPath = new Map(files.map((f) => [f.file, f]));
  const children = new Map<string, Map<string, string>>();
  const parent = new Map<string, string>();
  const crates = new Map<string, string>();
  const scopeItems = new Map<string, Map<string, Ref[]>>();
  const scopeUses = new Map<string, { named: Map<string, RustUse[]>; globs: RustUse[] }>();
  const implsOf = new Map<string, Ref[]>();
  const traits = new Map<string, Ref[]>();
  const methodsNamed = new Map<string, Ref[]>();
  const macros = new Map<string, Ref[]>();
  const typesNamed = new Map<string, Ref[]>();
  const push = <K, V>(map: Map<K, V[]>, key: K, value: V) => {
    const list = map.get(key);
    if (list === undefined) map.set(key, [value]);
    else list.push(value);
  };
  const child = (module: string, name: string, id: string) => {
    let map = children.get(module);
    if (map === undefined) children.set(module, (map = new Map()));
    if (!map.has(name)) map.set(name, id);
    if (!parent.has(id)) parent.set(id, module);
  };
  const itemOf = (r: Ref) => r.file.names.items[r.index]!;
  const isMethod = (f: File, index: number) => {
    const item = f.names.items[index]!;
    const container = item.parent < 0 ? undefined : f.names.items[item.parent]!;
    return item.kind === "fn" && (container?.kind === "impl" || container?.kind === "trait");
  };

  for (const f of files) {
    const lib = /(?:^|\/)([^/]+)\/src\/lib\.rs$/.exec(f.file);
    if (lib !== null) crates.set(lib[1]!.replaceAll("-", "_"), `${f.file}#`);
    f.names.items.forEach((item, index) => {
      const ref = { file: f, index };
      const scope = f.scopes[index];
      if (item.kind === "mod" && item.body === true && scope !== undefined) child(scope, item.name, f.modules.get(index)!);
      if (scope !== undefined && item.kind !== "impl") {
        let map = scopeItems.get(scope);
        if (map === undefined) scopeItems.set(scope, (map = new Map()));
        push(map, item.name, ref);
      }
      if (item.kind === "impl" && item.unnamed !== true) push(implsOf, item.name, ref);
      if (item.kind === "trait") push(traits, item.name, ref);
      if (TYPES.has(item.kind)) push(typesNamed, item.name, ref);
      if (item.kind === "macro_rules") push(macros, item.name, ref);
      if (isMethod(f, index)) push(methodsNamed, item.name, ref);
    });
    for (const use of f.names.uses) {
      const scope = use.scope < 0 ? `${f.file}#` : f.names.items[use.scope]!.kind === "fn" ? `${f.file}@${use.scope}` : f.modules.get(use.scope)!;
      let entry = scopeUses.get(scope);
      if (entry === undefined) scopeUses.set(scope, (entry = { named: new Map(), globs: [] }));
      if (use.name === "*") entry.globs.push(use);
      else push(entry.named, use.name, use);
    }
    f.names.items.forEach((item, index) => {
      if (item.kind !== "mod" || item.body === true) return;
      const dirs: string[] = [];
      for (let p = item.parent; p >= 0; p = f.names.items[p]!.parent) if (f.names.items[p]!.kind === "mod") dirs.unshift(f.names.items[p]!.name);
      const base = childDir(f.file) + dirs.map((x) => `${x}/`).join("");
      const target = byPath.get(`${base}${item.name}.rs`) ?? byPath.get(`${base}${item.name}/mod.rs`);
      if (target !== undefined) child(f.scopes[index] ?? `${f.file}#`, item.name, `${target.file}#`);
    });
  }

  const bodies = new Map(files.flatMap((f) => [...f.bodies]));
  const moduleOfScope = (scope: string): string => (scope.includes("#") ? scope : (bodies.get(scope) ?? `${scope.slice(0, scope.lastIndexOf("@"))}#`));
  const rootOf = (module: string): string => {
    for (let m = module, n = 0; n < 64; n++) {
      const up = parent.get(m);
      if (up === undefined) return m;
      m = up;
    }
    return module;
  };

  type Found = { modules: string[]; items: Ref[] };
  const NOTHING: Found = { modules: [], items: [] };
  /** What `name` means in `scope`: items declared there, or brought in by its `use` entries. */
  const scopeCache = new Map<string, Map<string, Found>>();
  const inScope = (scope: string, name: string, depth: number): Found => {
    let names = scopeCache.get(scope);
    if (names === undefined) scopeCache.set(scope, (names = new Map()));
    const cached = names.get(name);
    if (cached !== undefined) return cached;
    const found = lookIn(scope, name, depth);
    if (depth === 0) names.set(name, found);
    return found;
  };
  const globCache = new Map<RustUse, string[]>();
  const lookIn = (scope: string, name: string, depth: number): Found => {
    const declared = scopeItems.get(scope)?.get(name);
    const sub = scope.includes("#") ? children.get(scope)?.get(name) : undefined;
    if (declared !== undefined || sub !== undefined) return { modules: sub === undefined ? [] : [sub], items: declared ?? [] };
    const uses = scopeUses.get(scope);
    if (uses === undefined || depth > 6) return NOTHING;
    const found: Found = { modules: [], items: [] };
    const module = moduleOfScope(scope);
    for (const use of uses.named.get(name) ?? []) {
      const r = resolvePath(module, use.path, depth + 1);
      found.items.push(...r.items);
      found.modules.push(...r.modules);
    }
    for (const use of uses.globs) {
      let modules = globCache.get(use);
      if (modules === undefined) globCache.set(use, (modules = use.path.length === 0 ? [module] : resolvePath(module, use.path, depth + 1).modules));
      for (const m of modules) {
        const r = inScope(m, name, depth + 1);
        found.items.push(...r.items);
        found.modules.push(...r.modules);
      }
    }
    return found;
  };
  /** What a path names, from `module`: `crate::`, `self::`, `super::`, a crate name, a child module, or an imported name. */
  const pathCache = new Map<string, Found>();
  const resolvePath = (module: string, segments: readonly string[], depth: number): Found => {
    if (depth > 0) return walkPath(module, segments, depth);
    const key = `${module}\0${segments.join("::")}`;
    let found = pathCache.get(key);
    if (found === undefined) pathCache.set(key, (found = walkPath(module, segments, depth)));
    return found;
  };
  const walkPath = (module: string, segments: readonly string[], depth: number): Found => {
    if (depth > 8) return { modules: [], items: [] };
    const [first, ...rest] = segments;
    let current: string[];
    if (first === "crate") current = [rootOf(module)];
    else if (first === "self") current = [module];
    else if (first === "super") current = parent.has(module) ? [parent.get(module)!] : [];
    else if (first !== undefined && crates.has(first) && !children.get(module)?.has(first)) current = [crates.get(first)!];
    else {
      const r = inScope(module, first ?? "", depth + 1);
      if (rest.length === 0) return r;
      current = r.modules;
      if (current.length === 0) return { modules: [], items: [] };
    }
    for (let k = 0; k < rest.length; k++) {
      const s = rest[k]!;
      if (s === "super") {
        current = current.flatMap((m) => (parent.has(m) ? [parent.get(m)!] : []));
        continue;
      }
      if (s === "self") continue;
      if (k === rest.length - 1) {
        const found: Found = { modules: [], items: [] };
        for (const m of current) {
          const r = inScope(m, s, depth + 1);
          found.items.push(...r.items);
          found.modules.push(...r.modules);
        }
        return found;
      }
      current = current.flatMap((m) => inScope(m, s, depth + 1).modules);
    }
    return { modules: current, items: [] };
  };

  /** Methods named `name` that a value of type `type` has: inherent first, then trait impls, then trait defaults. */
  const methodsOf = (type: string | undefined, name: string): Ref[] | undefined => {
    if (type === undefined) return undefined;
    const impls = implsOf.get(type);
    const isTrait = traits.get(type);
    if (impls === undefined && isTrait === undefined) return undefined;
    const inside = (container: Ref) => (methodsNamed.get(name) ?? []).filter((m) => m.file === container.file && itemOf(m).parent === container.index);
    const inherent = (impls ?? []).filter((r) => itemOf(r).trait === undefined).flatMap(inside);
    if (inherent.length > 0) return inherent;
    const implemented = (impls ?? []).filter((r) => itemOf(r).trait !== undefined).flatMap(inside);
    if (implemented.length > 0) return implemented;
    const traitNames = new Set([...(impls ?? []).flatMap((r) => (itemOf(r).trait === undefined ? [] : [itemOf(r).trait!])), ...(isTrait ? [type] : [])]);
    return [...traitNames].flatMap((t) => (traits.get(t) ?? []).flatMap(inside));
  };
  /** The enclosing `impl` or trait of an item: its type name. */
  const selfOf = (f: File, index: number): string | undefined => {
    for (let p = f.names.items[index]!.parent; p >= 0; p = f.names.items[p]!.parent) {
      const item = f.names.items[p]!;
      if (item.kind === "impl") return item.unnamed === true ? undefined : item.name;
      if (item.kind === "trait") return item.name;
    }
    return undefined;
  };
  /** Field types of the structs named `type`, as written; the first struct of that name to state a field wins. */
  const fieldCache = new Map<string, Map<string, string>>();
  const fieldsOf = (type: string): Map<string, string> => {
    let fields = fieldCache.get(type);
    if (fields !== undefined) return fields;
    fields = new Map();
    for (const r of typesNamed.get(type) ?? []) for (const [name, t] of itemOf(r).fields ?? []) if (!fields.has(name)) fields.set(name, t);
    fieldCache.set(type, fields);
    return fields;
  };
  const unique = (refs: readonly Ref[]): readonly Ref[] => {
    if (refs.length <= 1) return refs;
    return [...new Map(refs.map((r) => [`${r.file.file}@${r.index}`, r])).values()];
  };
  const one = (refs: readonly Ref[] | undefined) => (refs !== undefined && unique(refs).length === 1 ? refs[0] : undefined);
  const returnOf = (r: Ref | undefined) => (r === undefined ? undefined : itemOf(r).returns);
  /** The type a method call on a value of type `type` returns. */
  const callReturn = (type: string, name: string): string | undefined => {
    const t = deref(type);
    const { base, args } = parts(t);
    if (/^(unwrap|expect|unwrap_or_default|unwrap_or|unwrap_or_else)$/.test(name)) return base === "Option" || base === "Result" ? args[0] : undefined;
    if (/^(clone|to_owned|as_ref|as_mut|by_ref)$/.test(name)) return t;
    if (/^(lock|read|write)$/.test(name) && (base === "Mutex" || base === "RwLock")) return args[0] === undefined ? undefined : `Result<${args[0]}>`;
    if (/^(borrow|borrow_mut|get_mut)$/.test(name) && (base === "RefCell" || base === "Mutex" || base === "RwLock")) return args[0];
    return returnOf(one(methodsOf(base, name)));
  };
  /** The type an expression of item `owner` has, by what its text states; undefined when unknown. */
  const typeOf = (f: File, owner: number, t: RustType): string | undefined => {
    if ("type" in t) return t.type;
    if ("try" in t) {
      const inner = typeOf(f, owner, t.try);
      if (inner === undefined) return undefined;
      const { base, args } = parts(deref(inner));
      return base === "Option" || base === "Result" ? args[0] : undefined;
    }
    if ("field" in t) {
      const receiver = typeOf(f, owner, t.of);
      return receiver === undefined ? undefined : fieldsOf(parts(deref(receiver)).base).get(t.field);
    }
    if ("method" in t) {
      const receiver = typeOf(f, owner, t.of);
      return receiver === undefined ? undefined : callReturn(receiver, t.method);
    }
    const chain = f.chains[owner]!;
    if ("call" in t) {
      for (const scope of chain) {
        const found = inScope(scope, t.call, 0).items;
        if (found.length === 0) continue;
        const fn = one(found);
        const item = fn === undefined ? undefined : itemOf(fn);
        if (item?.kind === "fn") return item.returns;
        if (item !== undefined && TYPES.has(item.kind)) return item.name; // a tuple struct
        return undefined;
      }
      return undefined;
    }
    const segments = t.path;
    const name = segments.at(-1)!;
    const qualifier = segments.slice(0, -1);
    if (qualifier.length === 1 && qualifier[0] === "Self") return returnOf(one(methodsOf(selfOf(f, owner), name)));
    const direct = one(resolvePath(chain.at(-1)!, segments, 0).items);
    if (direct !== undefined && itemOf(direct).kind === "fn") return itemOf(direct).returns;
    return returnOf(one(methodsOf(qualifier.at(-1), name)));
  };

  // An edge is a pair of symbols; the item of each end gives the symbol it counts for.
  const pairs = new Map<string, readonly [SymbolId, SymbolId]>();
  const add = (f: File, owner: number, targets: readonly Ref[]) => {
    if (targets.length !== 1) return; // several candidates: the text cannot choose
    const from = f.names.items[owner]!.symbol;
    const to = itemOf(targets[0]!).symbol;
    if (from === undefined || to === undefined) return;
    const pair = [`${f.file}#${from}`, `${targets[0]!.file.file}#${to}`] as const;
    if (pair[0] !== pair[1]) pairs.set(`${pair[0]}\0${pair[1]}`, pair);
  };

  const wanted = new Set<string>();
  for (const f of files) {
    for (const item of f.names.items) wanted.add(item.name);
    for (const use of f.names.uses) if (use.name !== "*") wanted.add(use.name); // an alias names an item by another name
  }
  const foreign = new Set<string>();
  const untyped: [File, RustRef][] = [];
  for (const f of files) {
    for (const ref of f.names.refs) {
      if (!wanted.has(ref.name) && !(ref.path ?? []).some((s) => wanted.has(s))) continue;
      const owner = ref.item;
      const module = f.chains[owner]!.at(-1)!;
      if (ref.form === "macro") {
        add(f, owner, macros.get(ref.name) ?? []);
        continue;
      }
      if (ref.form === "bare") {
        let found: Ref[] = [];
        for (const scope of f.chains[owner]!) {
          found = inScope(scope, ref.name, 0).items;
          if (found.length > 0) break;
        }
        found = found.filter((r) => itemOf(r).kind !== "mod");
        if (found.length === 0) continue;
        // A lone lowercase name that the owner also binds is a variable, not the item.
        if (ref.bound === true && !TYPES.has(itemOf(found[0]!).kind)) continue;
        add(f, owner, unique(found));
        continue;
      }
      if (ref.form === "path") {
        const qualifier = ref.path!;
        if (qualifier.length === 1 && qualifier[0] === "Self") {
          add(f, owner, methodsOf(selfOf(f, owner), ref.name) ?? []);
          continue;
        }
        const resolved = resolvePath(module, [...qualifier, ref.name], 0);
        if (resolved.items.length > 0) {
          add(f, owner, unique(resolved.items.filter((r) => itemOf(r).kind !== "mod")));
          continue;
        }
        // `Type::name`: the type is the last qualifier segment.
        const prefix = resolvePath(module, qualifier, 0);
        const typeItems = prefix.items.filter((r) => TYPES.has(itemOf(r).kind));
        if (typeItems.length > 0) add(f, owner, unique(typeItems));
        const type = typeItems.length > 0 ? itemOf(typeItems[0]!).name : prefix.modules.length === 0 ? qualifier.at(-1)! : undefined;
        if (type !== undefined) add(f, owner, methodsOf(type, ref.name) ?? []);
        continue;
      }
      // A method call: by the receiver's type when the text states it; else, after every other reference, by name.
      const type = ref.receiver === undefined ? undefined : typeOf(f, owner, ref.receiver);
      const base = type === undefined ? undefined : parts(deref(type)).base;
      const methods = methodsOf(base, ref.name);
      if (methods !== undefined) add(f, owner, methods);
      else if (base !== undefined) foreign.add(ref.name);
      else untyped.push([f, ref]);
    }
  }
  // A call on a receiver of unknown type goes to the only method of that name, unless the code also calls that name on a type outside the indexed files.
  for (const [f, ref] of untyped) if (!foreign.has(ref.name)) add(f, ref.item, unique(methodsNamed.get(ref.name) ?? []));
  return [...pairs.values()];
}
