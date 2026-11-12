/**
 * module: [[memod-symbol-refs]]
 * boundary: pure
 * imports: oxc-parser, ./types.ts
 * decided: a scope walk over the oxc syntax tree, written here, because oxc-parser's JavaScript API returns no scopes or bindings, and a word scan cannot tell a shadowing local from an import
 */
import { visitorKeys } from "oxc-parser";
import type { SymbolRef } from "./types.ts";

/** An oxc syntax node, read by key. */
type Node = { readonly type: string; readonly [key: string]: unknown };

/** What a name means outside any local scope: a top-level declaration of the file, or an import binding. */
export interface ModuleScope {
  /** Top-level names in the value space (functions, variables, classes, enums, namespaces). */
  readonly values: ReadonlySet<string>;
  /** Top-level names in the type space (classes, enums, interfaces, type aliases, namespaces). */
  readonly types: ReadonlySet<string>;
  /** Local name of each import binding: the specifier, the name the other file exports ("default"; "*" for a namespace import), and whether the binding is `import type`. */
  readonly imports: ReadonlyMap<string, { readonly specifier: string; readonly imported: string; readonly typeOnly: boolean }>;
}

interface Scope {
  readonly values: Set<string>;
  readonly types: Set<string>;
}

type Space = "value" | "type";

/** TS nodes that hold runtime code; every other `TS*` node is a type, so names inside it are erased. */
const VALUE_TS = new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "TSTypeAssertion",
  "TSInstantiationExpression",
  "TSEnumDeclaration",
  "TSEnumBody",
  "TSEnumMember",
  "TSModuleDeclaration",
  "TSModuleBlock",
  "TSParameterProperty",
  "TSExportAssignment",
  "TSImportEqualsDeclaration",
  "TSExternalModuleReference",
  "TSDeclareFunction",
  "TSEmptyBodyFunctionExpression",
  "TSAbstractMethodDefinition",
  "TSAbstractPropertyDefinition",
  "TSAbstractAccessorProperty",
  "TSNamespaceExportDeclaration",
]);

const FUNCTIONS = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
  "TSDeclareFunction",
  "TSEmptyBodyFunctionExpression",
  "TSFunctionType",
  "TSConstructorType",
  "TSMethodSignature",
  "TSCallSignatureDeclaration",
  "TSConstructSignatureDeclaration",
]);

/** Class and object members whose `key` is a name, not a reference, unless computed. */
const KEYED = new Set([
  "Property",
  "PropertyDefinition",
  "AccessorProperty",
  "MethodDefinition",
  "TSAbstractMethodDefinition",
  "TSAbstractPropertyDefinition",
  "TSAbstractAccessorProperty",
  "TSPropertySignature",
  "TSMethodSignature",
]);

const isNode = (x: unknown): x is Node => typeof x === "object" && x !== null && typeof (x as Node).type === "string";

function children(node: Node, skip: readonly string[] = []): Node[] {
  const out: Node[] = [];
  for (const key of visitorKeys[node.type] ?? []) {
    if (skip.includes(key)) continue;
    const v = node[key];
    if (Array.isArray(v)) for (const c of v) isNode(c) && out.push(c);
    else if (isNode(v)) out.push(v);
  }
  return out;
}

/** The names a binding pattern declares. */
function patternNames(p: unknown): string[] {
  if (!isNode(p)) return [];
  switch (p.type) {
    case "Identifier":
      return [p.name as string];
    case "ObjectPattern":
      return (p.properties as Node[]).flatMap((q) => patternNames(q.type === "RestElement" ? q.argument : q.value));
    case "ArrayPattern":
      return (p.elements as unknown[]).flatMap(patternNames);
    case "RestElement":
      return patternNames(p.argument);
    case "AssignmentPattern":
      return patternNames(p.left);
    case "TSParameterProperty":
      return patternNames(p.parameter);
    default:
      return [];
  }
}

/**
 * owns: [[memod-scope-walk]]
 * post: the names statement `s` binds in its block, as values and as types; `var` names, destructured names and the declaration inside an `export` included.
 */
export function statementNames(s: Node): { values: string[]; types: string[] } {
  const id = (s.id as Node | null | undefined)?.type === "Identifier" ? [(s.id as Node).name as string] : [];
  switch (s.type) {
    case "ExportNamedDeclaration":
    case "ExportDefaultDeclaration":
      return isNode(s.declaration) ? statementNames(s.declaration) : { values: [], types: [] };
    case "VariableDeclaration":
      return { values: (s.declarations as Node[]).flatMap((d) => patternNames(d.id)), types: [] };
    case "FunctionDeclaration":
    case "TSDeclareFunction":
    case "TSImportEqualsDeclaration":
      return { values: id, types: [] };
    case "ClassDeclaration":
    case "TSEnumDeclaration":
    case "TSModuleDeclaration":
      return { values: id, types: id };
    case "TSInterfaceDeclaration":
    case "TSTypeAliasDeclaration":
      return { values: [], types: id };
    default:
      return { values: [], types: [] };
  }
}

/** `var` names declared anywhere in a function body, outside nested functions and classes. */
function varNames(node: Node, out: string[] = []): string[] {
  if (node.type === "VariableDeclaration" && node.kind === "var") out.push(...(node.declarations as Node[]).flatMap((d) => patternNames(d.id)));
  for (const c of children(node)) if (!FUNCTIONS.has(c.type) && c.type !== "ClassDeclaration" && c.type !== "ClassExpression") varNames(c, out);
  return out;
}

function typeParamNames(tp: unknown): string[] {
  return isNode(tp) ? (tp.params as Node[]).map((p) => (p.name as Node).name as string) : [];
}

/** `infer X` names inside a conditional type's `extends` clause. */
function inferNames(node: Node, out: string[] = []): string[] {
  if (node.type === "TSInferType") out.push(((node.typeParameter as Node).name as Node).name as string);
  for (const c of children(node)) inferNames(c, out);
  return out;
}

/**
 * owns: [[memod-scope-walk]]
 * pre: `nodes` are the parts of one top-level declaration; `module` describes the file's top-level names and import bindings.
 * post: one SymbolRef per top-level name or import binding that an identifier in `nodes` refers to, sorted by specifier and name; a name a local binding shadows (a parameter, a block, catch or loop variable, a nested function or class, a type parameter, an `infer` name) gives none.
 * post: a top-level declaration hides an import binding of the same name.
 * post: a reference through a namespace import (`ns.foo`, `ns.Foo` in a type, `<ns.Foo />`) names the member `foo`; a namespace binding used any other way gives none.
 * post: keys of object literals, class members and type members, member names after `.`, labels, and JSX attribute names are not references; a lowercase JSX tag is an intrinsic element, not a reference.
 * post: `typeOnly` is true when every use is erased at run time: inside a type, `typeof` in a type included, or through `import type`.
 * post: values and types are separate spaces: a parameter hides only a value, a type parameter only a type.
 */
export function symbolRefs(nodes: readonly Node[], module: ModuleScope): SymbolRef[] {
  const found = new Map<string, { name: string; specifier?: string; typeOnly: boolean }>();
  const stack: Scope[] = [];

  const add = (name: string, specifier: string | undefined, typeOnly: boolean) => {
    const key = `${specifier ?? ""}\0${name}`;
    const was = found.get(key);
    found.set(key, { name, ...(specifier === undefined ? {} : { specifier }), typeOnly: (was?.typeOnly ?? true) && typeOnly });
  };
  const local = (name: string, space: Space) => stack.some((s) => (space === "value" ? s.values : s.types).has(name));
  /** What `name` refers to when no local scope holds it. */
  const outer = (name: string, space: Space) => {
    if ((space === "value" ? module.values : module.types).has(name)) return "top" as const;
    if (module.values.has(name) || module.types.has(name)) return undefined; // declared at top level in the other space only
    return module.imports.get(name);
  };
  const reference = (name: string, space: Space, erased: boolean) => {
    if (local(name, space)) return;
    const o = outer(name, space);
    if (o === "top") add(name, undefined, erased);
    else if (o !== undefined && o.imported !== "*") add(o.imported, o.specifier, erased || o.typeOnly);
  };
  /** `ns.member` where `ns` may be a namespace import; true when it was one. */
  const member = (object: Node, name: string, space: Space, erased: boolean): boolean => {
    const n = object.name as string;
    if (local(n, space)) return false;
    const o = outer(n, space);
    if (o === "top" || o === undefined || o.imported !== "*") return false;
    add(name, o.specifier, erased || o.typeOnly);
    return true;
  };
  const scoped = (values: Iterable<string>, types: Iterable<string>, body: () => void) => {
    stack.push({ values: new Set(values), types: new Set(types) });
    body();
    stack.pop();
  };

  /** A block's own lexical names; `var` names are added at the function level. */
  const blockNames = (stmts: readonly Node[]) => {
    const values: string[] = [];
    const types: string[] = [];
    for (const s of stmts) {
      const n = statementNames(s);
      values.push(...n.values);
      types.push(...n.types);
    }
    return { values, types };
  };

  const walkAll = (nodes: readonly Node[], erased: boolean, space: Space) => {
    for (const n of nodes) walk(n, erased, space);
  };

  /** A binding pattern: its names are declared elsewhere; walk defaults, computed keys, decorators and types. */
  const pattern = (p: Node, erased: boolean) => {
    switch (p.type) {
      case "Identifier":
        return walkAll(children(p), erased, "value");
      case "ObjectPattern":
        for (const q of p.properties as Node[]) {
          if (q.type === "RestElement") pattern(q, erased);
          else {
            if (q.computed === true) walk(q.key as Node, erased, "value");
            pattern(q.value as Node, erased);
          }
        }
        return walkAll(children(p, ["properties"]), erased, "value");
      case "ArrayPattern":
        for (const e of p.elements as unknown[]) if (isNode(e)) pattern(e, erased);
        return walkAll(children(p, ["elements"]), erased, "value");
      case "RestElement":
        pattern(p.argument as Node, erased);
        return walkAll(children(p, ["argument"]), erased, "value");
      case "AssignmentPattern":
        pattern(p.left as Node, erased);
        return walkAll(children(p, ["left"]), erased, "value");
      case "TSParameterProperty":
        walkAll((p.decorators as Node[] | undefined) ?? [], erased, "value");
        return pattern(p.parameter as Node, erased);
      default:
        return walk(p, erased, "value"); // an assignment target such as `a.b`
    }
  };

  const fn = (f: Node, erased: boolean) => {
    const params = (f.params as Node[] | undefined) ?? [];
    const body = f.body as Node | null | undefined;
    const values = [...params.flatMap(patternNames), ...(f.type === "FunctionExpression" && isNode(f.id) ? [f.id.name as string] : [])];
    const stmts = body?.type === "BlockStatement" ? (body.body as Node[]) : [];
    const inner = blockNames(stmts);
    const vars = isNode(body) ? varNames(body) : [];
    scoped([...values, ...inner.values, ...vars], [...typeParamNames(f.typeParameters), ...inner.types], () => {
      for (const tp of isNode(f.typeParameters) ? (f.typeParameters.params as Node[]) : []) walkAll(children(tp, ["name"]), true, "type");
      for (const p of params) pattern(p, erased || f.type.startsWith("TS"));
      if (isNode(f.returnType)) walk(f.returnType, true, "type");
      if (body?.type === "BlockStatement") walkAll(stmts, erased, "value");
      else if (isNode(body)) walk(body, erased, "value");
    });
  };

  const cls = (c: Node, erased: boolean) => {
    walkAll((c.decorators as Node[] | undefined) ?? [], erased, "value");
    if (isNode(c.superClass)) walk(c.superClass, erased, "value");
    const self = c.type === "ClassExpression" && isNode(c.id) ? [c.id.name as string] : [];
    scoped(self, [...self, ...typeParamNames(c.typeParameters)], () => {
      for (const tp of isNode(c.typeParameters) ? (c.typeParameters.params as Node[]) : []) walkAll(children(tp, ["name"]), true, "type");
      if (isNode(c.superTypeArguments)) walk(c.superTypeArguments, true, "type");
      walkAll((c.implements as Node[] | undefined) ?? [], true, "type");
      walk(c.body as Node, erased, "value");
    });
  };

  function walk(node: Node, erasedIn: boolean, spaceIn: Space): void {
    const isType = node.type.startsWith("TS") && !VALUE_TS.has(node.type);
    const erased = erasedIn || isType;
    const space: Space = isType && node.type !== "TSQualifiedName" ? "type" : spaceIn;
    if (FUNCTIONS.has(node.type)) return fn(node, erased);
    if (KEYED.has(node.type)) {
      if (node.computed === true) walk(node.key as Node, erased, "value");
      return walkAll(children(node, ["key"]), erased, space);
    }
    switch (node.type) {
      case "Identifier":
        reference(node.name as string, space, erased);
        return walkAll(children(node), erased, space);
      case "JSXIdentifier":
        if (!/^[a-z]/.test(node.name as string)) reference(node.name as string, "value", erased);
        return;
      case "MemberExpression":
        if (node.computed !== true && (node.object as Node).type === "Identifier" && member(node.object as Node, (node.property as Node).name as string, "value", erased)) return;
        walk(node.object as Node, erased, "value");
        if (node.computed === true) walk(node.property as Node, erased, "value");
        return;
      case "TSQualifiedName":
        if ((node.left as Node).type === "Identifier" && member(node.left as Node, (node.right as Node).name as string, space, erased)) return;
        return walk(node.left as Node, erased, space);
      case "JSXMemberExpression":
        if ((node.object as Node).type === "JSXIdentifier" && member(node.object as Node, (node.property as Node).name as string, "value", erased)) return;
        return walk(node.object as Node, erased, "value");
      case "TSTypeQuery":
        walk(node.exprName as Node, true, "value");
        return walkAll(children(node, ["exprName"]), true, "type");
      case "JSXAttribute":
        return isNode(node.value) ? walk(node.value, erased, "value") : undefined;
      case "JSXClosingElement":
      case "JSXNamespacedName":
      case "MetaProperty":
      case "BreakStatement":
      case "ContinueStatement":
      case "ImportAttribute":
      case "TSImportType":
        return;
      case "LabeledStatement":
        return walk(node.body as Node, erased, space);
      case "TSTypePredicate":
        return isNode(node.typeAnnotation) ? walk(node.typeAnnotation, true, "type") : undefined;
      case "TSNamedTupleMember":
        return walk(node.elementType as Node, true, "type");
      case "TSIndexSignature":
        for (const p of node.parameters as Node[]) walkAll(children(p), true, "type");
        return walkAll(children(node, ["parameters"]), true, "type");
      case "TSEnumMember":
        return isNode(node.initializer) ? walk(node.initializer, erased, "value") : undefined;
      case "TSEnumDeclaration": {
        const members = ((node.body as Node).members as Node[]).flatMap((m) => ((m.id as Node).type === "Identifier" ? [(m.id as Node).name as string] : []));
        return scoped(members, [], () => walk(node.body as Node, erased, "value"));
      }
      case "TSModuleDeclaration": {
        const body = node.body as Node | null;
        if (body?.type !== "TSModuleBlock") return isNode(body) ? walk(body, erased, space) : undefined;
        const n = blockNames(body.body as Node[]);
        return scoped(n.values, n.types, () => walkAll(body.body as Node[], erased, "value"));
      }
      case "TSInterfaceDeclaration":
      case "TSTypeAliasDeclaration":
        return scoped([], typeParamNames(node.typeParameters), () => walkAll(children(node, ["id"]), true, "type"));
      case "TSTypeParameter":
        return walkAll(children(node, ["name"]), true, "type");
      case "TSMappedType":
        return scoped([], [(node.key as Node).name as string], () => walkAll(children(node, ["key"]), true, "type"));
      case "TSInferType":
        return walkAll(children(node.typeParameter as Node, ["name"]), true, "type");
      case "TSConditionalType":
        walk(node.checkType as Node, true, "type");
        scoped([], inferNames(node.extendsType as Node), () => {
          walk(node.extendsType as Node, true, "type");
          walk(node.trueType as Node, true, "type");
        });
        return walk(node.falseType as Node, true, "type");
      case "ClassDeclaration":
      case "ClassExpression":
        return cls(node, erased);
      case "VariableDeclarator":
        pattern(node.id as Node, erased);
        return isNode(node.init) ? walk(node.init, erased, "value") : undefined;
      case "BlockStatement":
      case "StaticBlock":
      case "TSModuleBlock": {
        const n = blockNames(node.body as Node[]);
        return scoped(n.values, n.types, () => walkAll(node.body as Node[], erased, "value"));
      }
      case "SwitchStatement": {
        walk(node.discriminant as Node, erased, "value");
        const n = blockNames((node.cases as Node[]).flatMap((c) => c.consequent as Node[]));
        return scoped(n.values, n.types, () => walkAll(node.cases as Node[], erased, "value"));
      }
      case "ForStatement":
      case "ForInStatement":
      case "ForOfStatement": {
        const head = (node.type === "ForStatement" ? node.init : node.left) as Node | null;
        const names = head?.type === "VariableDeclaration" ? (head.declarations as Node[]).flatMap((d) => patternNames(d.id)) : [];
        return scoped(names, [], () => walkAll(children(node), erased, "value"));
      }
      case "CatchClause": {
        const param = node.param as Node | null;
        return scoped(patternNames(param), [], () => {
          if (param !== null) pattern(param, erased);
          walk(node.body as Node, erased, "value");
        });
      }
      default:
        return walkAll(children(node), erased, space);
    }
  }

  for (const n of nodes) walk(n, false, "value");
  return [...found.values()]
    .sort((a, b) => ((a.specifier ?? "") < (b.specifier ?? "") ? -1 : (a.specifier ?? "") > (b.specifier ?? "") ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
