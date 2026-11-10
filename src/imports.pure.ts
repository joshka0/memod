/**
 * module: [[memod-import-graph]]
 * boundary: pure
 * imports: ./types.ts
 */
import type { Index } from "./types.ts";

/**
 * owns: [[memod-import-graph]]
 * post: resolves `./` and `../` specifiers against the folder of `from`, in POSIX form.
 * post: a Zig specifier ending in `.zig` is relative to `from` without `./`, as `@import` reads it.
 * post: returns undefined for a package specifier.
 */
export function resolveImport(from: string, specifier: string): string | undefined {
  if (!specifier.startsWith(".") && !(from.endsWith(".zig") && specifier.endsWith(".zig"))) return undefined;
  const parts = from.split("/").slice(0, -1);
  for (const p of specifier.split("/")) {
    if (p === "..") parts.pop();
    else if (p !== ".") parts.push(p);
  }
  return parts.join("/");
}

/**
 * owns: [[memod-import-graph]]
 * post: the files that a Rust `use` path in `from` can name: for each prefix of the path, `<module>.rs` and `<module>/mod.rs`; for the crate root, `lib.rs` and `main.rs`.
 * post: `crate::` starts at the nearest `src` folder above `from` (the folder of `from` when there is none); `self::` starts at the module of `from`; each `super::` goes one module up.
 * post: no files for a file that is not `.rs`, for a path that starts with another name (a crate such as `std`), and for a `super` above the crate root.
 * decided: a path gives candidates, not one file, because only the compiler knows which segment is the module and which is the item
 */
export function rustImportTargets(from: string, specifier: string): readonly string[] {
  if (!from.endsWith(".rs")) return [];
  const dir = from.split("/").slice(0, -1);
  const base = from.split("/").at(-1)!;
  const src = dir.lastIndexOf("src");
  const root = src >= 0 ? dir.slice(0, src + 1) : dir;
  const segments = specifier.split("::");
  let at: string[];
  if (segments[0] === "crate") {
    at = root;
    segments.shift();
  } else if (segments[0] === "self" || segments[0] === "super") {
    at = base === "mod.rs" || base === "lib.rs" || base === "main.rs" ? dir : [...dir, base.slice(0, -3)];
    while (segments[0] === "self" || segments[0] === "super") if (segments.shift() === "super") at = at.slice(0, -1);
    if (at.length < root.length) return [];
  } else return [];
  const out: string[] = [];
  for (let k = 0; k <= segments.length; k++) {
    const module = [...at, ...segments.slice(0, k)].join("/");
    if (module === root.join("/")) out.push(`${module}/lib.rs`, `${module}/main.rs`);
    else out.push(`${module}.rs`, `${module}/mod.rs`);
  }
  return out.map((p) => p.replace(/^\//, ""));
}

/**
 * owns: [[memod-import-graph]]
 * post: the `.ex` files, other than `from`, that define the Elixir module `specifier`; none when `from` is not an `.ex` file.
 * decided: an Elixir module name is looked up in the Index, not turned into a path, because Elixir does not bind a module to a file path (Phoenix keeps `MyAppWeb.UserController` in `controllers/user_controller.ex`)
 */
export function elixirImportTargets(index: Index, from: string, specifier: string): readonly string[] {
  if (!from.endsWith(".ex")) return [];
  return index.files.flatMap((f) => (f.file !== from && f.file.endsWith(".ex") && f.modules?.includes(specifier) ? [f.file] : []));
}

/**
 * owns: [[memod-import-graph]]
 * post: the `.kt` files, other than `from`, that declare the Kotlin name `specifier` or the name it is a member of; for a `.*` specifier, the files that declare a name directly in that package; none when `from` is not a `.kt` file.
 */
export function kotlinImportTargets(index: Index, from: string, specifier: string): readonly string[] {
  if (!from.endsWith(".kt")) return [];
  const star = specifier.endsWith(".*") ? specifier.slice(0, -1) : undefined;
  const names = (m: string) => (star === undefined ? specifier === m || specifier.startsWith(`${m}.`) : m.startsWith(star) && !m.slice(star.length).includes("."));
  return index.files.flatMap((f) => (f.file !== from && f.file.endsWith(".kt") && f.modules?.some(names) ? [f.file] : []));
}

/**
 * owns: [[memod-import-graph]]
 * post: true when either file imports the other directly, type-only imports included; a Rust `use` path imports each file that `rustImportTargets` names, an Elixir module name imports each file that `elixirImportTargets` names, and a Kotlin name each file that `kotlinImportTargets` names.
 * post: also true when a Kotlin file uses, with no import, a name that the other Kotlin file declares in the same package (`uses`).
 * verified: verify-event-log
 */
export function importLinked(index: Index, a: string, b: string): boolean {
  const imports = (from: string, to: string) =>
    index.files.some(
      (f) =>
        f.file === from &&
        (f.imports.some(
          (i) =>
            resolveImport(from, i.specifier) === to ||
            rustImportTargets(from, i.specifier).includes(to) ||
            elixirImportTargets(index, from, i.specifier).includes(to) ||
            kotlinImportTargets(index, from, i.specifier).includes(to),
        ) ||
          (f.uses !== undefined && to.endsWith(".kt") && index.files.some((g) => g.file === to && g.modules?.some((m) => f.uses!.includes(m))))),
    );
  return imports(a, b) || imports(b, a);
}
