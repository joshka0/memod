/**
 * module: [[memod-skeleton-view]]
 * boundary: pure
 * imports: ./types.ts, ./imports.pure.ts
 */
import { elixirImportTargets, kotlinImportTargets, resolveImport, rustImportTargets } from "./imports.pure.ts";
import type { FileRecord, Index } from "./types.ts";

const COLS = 4;

function nodeId(name: string): string {
  return name.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase();
}

function topicsOf(f: FileRecord, index: Index): string {
  const owned = index.symbols.flatMap((s) =>
    s.file === f.file ? s.tags.flatMap((t) => (t.kind === "owns" ? [t.topic] : [])) : [],
  );
  const topics = [...new Set(owned.length > 0 ? owned : f.header?.module ? [f.header.module] : [])].sort();
  return topics.map((t) => `[[${t}]]`).join(" ");
}

/**
 * owns: [[memod-skeleton-view]]
 * post: one Archify architecture component per indexed file, labelled with the topics its symbols own.
 * post: pure modules sit inside one "pure units" boundary; I/O modules and packages sit outside it.
 * post: one connection per value import of a local file or package; type-only imports draw no edge.
 * post: an import that names an indexed file (a relative path, a Rust `use` path, an Elixir module, a Kotlin name) gives no package node.
 * decided: type-only imports draw no edge because every module imports the shared types and those edges hide the call structure
 * post: the same Index yields identical JSON, so a committed diagram shows drift as a diff.
 * decided: the viewer is generated from the Index because a hand-drawn diagram drifts from the code
 */
export function toArchifyCandidate(index: Index, title: string, output: string): unknown {
  const files = [...index.files].sort((a, b) => a.file.localeCompare(b.file));
  const known = new Set(files.map((f) => f.file));
  const io = files.filter((f) => !f.header?.pure);
  const pure = files.filter((f) => f.header?.pure);
  /** The file that an import names; undefined for a package. */
  const targetOf = (f: FileRecord, specifier: string): string | undefined =>
    resolveImport(f.file, specifier) ?? rustImportTargets(f.file, specifier).find((t) => t !== f.file && known.has(t)) ?? elixirImportTargets(index, f.file, specifier)[0] ?? kotlinImportTargets(index, f.file, specifier)[0];
  const packages = [...new Set(files.flatMap((f) => f.imports.flatMap((i) => (targetOf(f, i.specifier) === undefined ? [i.specifier] : []))))].sort();

  const nodes = [
    ...io.map((f) => ({ id: nodeId(f.file), type: "frontend", label: f.file.split("/").pop()!, sublabel: topicsOf(f, index) || "no topic", band: 0 })),
    ...pure.map((f) => ({ id: nodeId(f.file), type: "backend", label: f.file.split("/").pop()!, sublabel: topicsOf(f, index) || "no topic", band: 1 })),
    ...packages.map((p) => ({ id: `pkg-${nodeId(p)}`, type: "external", label: p, sublabel: "package", band: 2 })),
  ];
  // Each band (I/O, pure, packages) starts on a new grid row.
  const components: object[] = [];
  let row = 0;
  for (const band of [0, 1, 2]) {
    const members = nodes.filter((n) => n.band === band);
    members.forEach(({ band: _, ...n }, i) => components.push({ ...n, row: row + Math.floor(i / COLS), col: i % COLS }));
    row += Math.ceil(members.length / COLS);
  }

  const connections = files.flatMap((f) =>
    f.imports.flatMap((i) => {
      if (i.typeOnly) return [];
      const target = targetOf(f, i.specifier);
      if (target !== undefined && !known.has(target)) return [];
      const to = target === undefined ? `pkg-${nodeId(i.specifier)}` : nodeId(target);
      return [{ id: `${nodeId(f.file)}--${to}`, from: nodeId(f.file), to }];
    }),
  );

  return {
    schema_version: 1,
    diagram_type: "architecture",
    meta: { title, output, quality_profile: "showcase", locale: "en" },
    layout: { mode: "grid", cols: COLS },
    components,
    boundaries:
      pure.length > 0 ? [{ kind: "region", label: "pure units (no I/O)", wraps: pure.map((f) => nodeId(f.file)) }] : [],
    connections,
  };
}
