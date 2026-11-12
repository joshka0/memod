/**
 * module: [[memod-swift-resolution]]
 * boundary: pure
 * imports: ./types.ts
 * decided: Swift names resolve when the graph is built, from every file's `names`, because a file's records must never depend on another file (adr-0002, adr-0005)
 */
import type { FileRecord, SwiftNames, SwiftParam, SwiftRef, SwiftType, SymbolId } from "./types.ts";

const TYPES = new Set(["class", "struct", "enum", "actor", "protocol", "extension"]);
const CALLABLE = new Set(["func", "init", "subscript"]);

/** True when a call with `labels`, and maybe a trailing closure, can call a declaration with `declared` parameters. */
function callable(declared: readonly SwiftParam[], labels: readonly string[], trailing: boolean): boolean {
  let j = 0;
  let closures = 0;
  for (const p of declared) {
    if (j < labels.length && p.label === labels[j]) j++;
    else if (p.optional === true) continue;
    else if (p.closure === true && trailing && closures++ === 0) continue;
    else return false;
  }
  return j === labels.length;
}

interface File {
  readonly file: string;
  readonly names: SwiftNames;
}

interface Ref {
  readonly file: File;
  readonly index: number;
}

/**
 * owns: [[memod-swift-resolution]]
 * post: one pair per owner and target symbol: `from` is the symbol whose code holds a reference, `to` the symbol that declares what it names; a declaration inside a function body counts for that function; a pair of one symbol with itself is dropped.
 * post: a reference is read only when its name is the name of a declaration of some file.
 * post: every indexed Swift file is one namespace; a `private` or `fileprivate` declaration is reached only from its own file.
 * post: `name(...)` inside a type goes to that type's methods first (implicit `self`), in its bodies, its extensions, and the types it inherits from or conforms to; else to free functions, those of the same file first.
 * post: `Type(...)` goes to the type and to its `init` whose labels match; a nested type is reached by its bare name only from inside the type around it.
 * post: `x.name(...)` goes to the methods of `x`'s type when the text states it: a parameter, an annotated or constructed local, a property, or a call's return type; else, when the type is unknown, to the only method of that name and labels, unless some call of that name has a receiver of a type no indexed file declares.
 * post: a receiver whose stated type is a protocol goes to the protocol's requirement, never to a conforming type's witness.
 * post: argument labels choose among overloads; a defaulted parameter and one trailing closure may be left out of a call.
 * post: a name left with several candidates gives no pair.
 * post: the result does not depend on the order of `files`.
 * decided: every indexed Swift file is one namespace because a Swift module sees its own declarations with no import, and tests reach the app's declarations through `@testable import`
 * decided: a type the text does not state (inferred types, closure parameters, a generic parameter's constraints, overloads by argument types, the witness a protocol call dispatches to) gives no edge because only the compiler knows it, and memod reads Swift with no compiler (adr-0005)
 */
export function swiftUses(records: readonly FileRecord[]): readonly (readonly [SymbolId, SymbolId])[] {
  const files: File[] = [];
  for (const r of records) if (r.names?.language === "swift") files.push({ file: r.file, names: r.names });
  files.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  const push = <K, V>(map: Map<K, V[]>, key: K, value: V) => {
    const list = map.get(key);
    if (list === undefined) map.set(key, [value]);
    else list.push(value);
  };
  const itemOf = (r: Ref) => r.file.names.items[r.index]!;
  const selfName = (name: string) => name.split(".").at(-1)!;
  const typesNamed = new Map<string, Ref[]>(); // types and extensions, by base name
  const freeNamed = new Map<string, Ref[]>();
  const membersNamed = new Map<string, Ref[]>();
  const wanted = new Set<string>();
  for (const f of files)
    f.names.items.forEach((item, index) => {
      const ref = { file: f, index };
      wanted.add(selfName(item.name));
      if (TYPES.has(item.kind)) push(typesNamed, selfName(item.name), ref);
      else if (item.parent >= 0 && TYPES.has(f.names.items[item.parent]!.kind)) push(membersNamed, item.name, ref);
      else push(freeNamed, item.name, ref);
    });
  const unique = (refs: readonly Ref[]) => [...new Map(refs.map((r) => [`${r.file.file}@${r.index}`, r])).values()];
  /** The declarations a call can reach: by labels, and by access. */
  const reach = (refs: readonly Ref[], from: File, labels: readonly string[] | undefined, trailing = false) =>
    refs.filter((r) => {
      if (itemOf(r).hidden === true && r.file !== from) return false;
      const declared = itemOf(r).params;
      return labels === undefined || declared === undefined || callable(declared, labels, trailing);
    });
  /** Members named `name` of type `type`: its bodies and extensions, then the types it inherits from or conforms to. */
  const membersOf = (type: string, name: string, depth = 0): Ref[] | undefined => {
    const containers = typesNamed.get(type);
    if (containers === undefined) return undefined;
    const direct = (membersNamed.get(name) ?? []).filter((m) => containers.some((c) => c.file === m.file && c.index === itemOf(m).parent));
    if (direct.length > 0 || depth > 4) return direct;
    const supers = new Set(containers.flatMap((c) => itemOf(c).inherits ?? []));
    return [...supers].flatMap((s) => membersOf(s, name, depth + 1) ?? []);
  };
  const selfOf = (f: File, index: number): string | undefined => {
    for (let p = f.names.items[index]!.parent; p >= 0; p = f.names.items[p]!.parent) if (TYPES.has(f.names.items[p]!.kind)) return selfName(f.names.items[p]!.name);
    return undefined;
  };
  const one = (refs: readonly Ref[] | undefined) => (refs !== undefined && unique(refs).length === 1 ? refs[0] : undefined);
  const propertyOf = (receiver: string, name: string) => {
    const property = one((membersOf(receiver, name) ?? []).filter((r) => !CALLABLE.has(itemOf(r).kind)));
    return property === undefined ? undefined : itemOf(property).property;
  };
  /** The type an expression of declaration `owner` has, by what its text states; undefined when unknown. */
  const typeOf = (f: File, owner: number, t: SwiftType): string | undefined => {
    if ("type" in t) return t.type;
    if ("named" in t) return typesNamed.has(t.named) ? t.named : undefined;
    if ("property" in t) {
      const receiver = typeOf(f, owner, t.of);
      return receiver === undefined ? undefined : propertyOf(receiver, t.property);
    }
    if ("method" in t) {
      const receiver = typeOf(f, owner, t.of);
      const m = receiver === undefined ? undefined : one(reach(membersOf(receiver, t.method) ?? [], f, t.labels));
      return m === undefined ? undefined : itemOf(m).returns;
    }
    const self = selfOf(f, owner);
    const m = one(reach((self === undefined ? undefined : membersOf(self, t.call)) || freeNamed.get(t.call) || [], f, t.labels));
    return m === undefined ? undefined : itemOf(m).returns;
  };

  const pairs = new Map<string, readonly [SymbolId, SymbolId]>();
  const add = (f: File, owner: number, targets: readonly Ref[]) => {
    const all = unique(targets);
    if (all.length !== 1) return; // several candidates: the text cannot choose
    const from = f.names.items[owner]!.symbol;
    const to = itemOf(all[0]!).symbol;
    if (from === undefined || to === undefined) return;
    const pair = [`${f.file}#${from}`, `${all[0]!.file.file}#${to}`] as const;
    if (pair[0] !== pair[1]) pairs.set(`${pair[0]}\0${pair[1]}`, pair);
  };
  const callables = (refs: readonly Ref[]) => refs.filter((r) => CALLABLE.has(itemOf(r).kind));
  const foreign = new Set<string>();
  const untyped: [File, SwiftRef][] = [];
  for (const f of files) {
    for (const ref of f.names.refs) {
      if (!wanted.has(ref.name)) continue;
      const { item: owner, name, labels } = ref;
      const trailing = ref.trailing === true;
      if (ref.form === "type") {
        // A nested type is visible by its bare name only inside the type around it.
        const around = new Set<string>();
        for (let p = f.names.items[owner]!.parent; p >= 0; p = f.names.items[p]!.parent) if (TYPES.has(f.names.items[p]!.kind)) around.add(selfName(f.names.items[p]!.name));
        const types = (typesNamed.get(name) ?? []).filter((r) => {
          const item = itemOf(r);
          if (item.kind === "extension") return false;
          return item.parent < 0 || around.has(TYPES.has(r.file.names.items[item.parent]!.kind) ? selfName(r.file.names.items[item.parent]!.name) : "");
        });
        add(f, owner, types);
        if (labels !== undefined && types.length > 0) add(f, owner, reach((membersOf(name, "init") ?? []).filter((r) => itemOf(r).kind === "init"), f, labels, trailing));
        continue;
      }
      if (ref.form === "bare") {
        const self = selfOf(f, owner);
        const members = self === undefined ? [] : callables(membersOf(self, name) ?? []);
        if (members.length > 0) {
          add(f, owner, reach(members, f, labels, trailing));
          continue;
        }
        const free = reach(callables(freeNamed.get(name) ?? []), f, labels, trailing);
        const local = free.filter((r) => r.file === f);
        add(f, owner, local.length > 0 ? local : free);
        continue;
      }
      const type = ref.receiver === undefined ? undefined : typeOf(f, owner, ref.receiver);
      const members = type === undefined ? undefined : membersOf(type, name);
      if (members !== undefined) add(f, owner, reach(callables(members), f, labels, trailing));
      else if (type !== undefined) foreign.add(name);
      else untyped.push([f, ref]);
    }
  }
  // A call on a receiver of unknown type goes to the only method of that name and labels, unless the code also calls that name on a type outside the indexed files.
  for (const [f, ref] of untyped) if (!foreign.has(ref.name)) add(f, ref.item, reach(callables(membersNamed.get(ref.name) ?? []), f, ref.labels, ref.trailing === true));
  return [...pairs.values()];
}
