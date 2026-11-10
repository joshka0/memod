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
 * post: true when either file imports the other directly, type-only imports included.
 * verified: verify-event-log
 */
export function importLinked(index: Index, a: string, b: string): boolean {
  const imports = (from: string, to: string) =>
    index.files.some((f) => f.file === from && f.imports.some((i) => resolveImport(from, i.specifier) === to));
  return imports(a, b) || imports(b, a);
}
