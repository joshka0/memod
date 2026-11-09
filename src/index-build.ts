/**
 * module: [[memod-index]]
 * boundary: io
 */
import { createHash } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Extracted } from "./extract.pure.ts";
import { git, lines, SOURCE, zlines } from "./repo.ts";
import type { CommitTouch, Index } from "./types.ts";

let loadedParser: ((file: string, text: string) => Extracted) | undefined;

/**
 * Loads the parser on first use, because loading oxc-parser costs up to a second on this fleet's busy Macs.
 * owns: [[memod-index]]
 */
export async function parser(): Promise<(file: string, text: string) => Extracted> {
  if (loadedParser === undefined) {
    const [{ extractRecords }, { extractZigRecords }] = await Promise.all([import("./extract.pure.ts"), import("./extract-zig.pure.ts")]);
    loadedParser = (f, t) => (f.endsWith(".zig") ? extractZigRecords : extractRecords)(f, t);
  }
  return loadedParser;
}

/** The modules whose code decides the records of a file; the cache key holds their hash. */
const PARSER_MODULES = ["extract.pure", "extract-zig.pure", "tags.pure"];

/**
 * Hash of the modules that make records and the oxc-parser version, so records made by another parser are never reused.
 * owns: [[memod-index]]
 */
export function parserId(): string {
  const self = fileURLToPath(import.meta.url);
  const ext = self.slice(self.lastIndexOf(".")); // .ts from src, .js from dist
  const hash = createHash("sha256");
  for (const m of PARSER_MODULES) hash.update(m).update(readFileSync(join(dirname(self), m + ext)));
  hash.update(readFileSync(createRequire(import.meta.url).resolve("oxc-parser/package.json")));
  return hash.digest("hex").slice(0, 16);
}

interface IndexCache {
  readonly parser: string;
  /** `<path>\0<blob id>` -> the file's records. */
  readonly entries: Readonly<Record<string, Extracted>>;
}

/**
 * owns: [[memod-index]]
 */
export function readCache(file: string, parser: string): IndexCache["entries"] {
  try {
    const cache = JSON.parse(readFileSync(file, "utf8")) as IndexCache;
    return cache.parser === parser ? cache.entries : {};
  } catch {
    return {}; // no cache yet, or a torn one
  }
}

/**
 * owns: [[memod-index]]
 * Indexes every source file in the worktree. With `cacheDir`, a tracked file that git reports unchanged against its index entry reuses the records cached for its path and blob id; every other file is read and parsed. A tracked file deleted from the worktree is left out.
 * decided: the cache is keyed by git blob id, not by size and mtime, because git's index detects same-size edits within one clock tick; a stale record would count a resolution with no fix (2026-11-09)
 */
export async function buildIndex(cacheDir?: string): Promise<Index> {
  const blobs = new Map<string, string>();
  for (const l of zlines(git("ls-files", "-z", "--stage", "--", ...SOURCE))) {
    const tab = l.indexOf("\t");
    blobs.set(l.slice(tab + 1), l.split(" ")[1]!); // `<mode> <blob> <stage>\t<path>`; a conflicted path is also in `modified`
  }
  const modified = new Set(zlines(git("diff", "-z", "--relative", "--name-only", "--", ...SOURCE)));
  const files = [...blobs.keys(), ...zlines(git("ls-files", "-z", "--others", "--exclude-standard", "--", ...SOURCE))];
  const cacheFile = cacheDir === undefined ? undefined : join(cacheDir, "index-cache.json");
  const parserKey = cacheFile === undefined ? "" : parserId();
  const cached = cacheFile === undefined ? {} : readCache(cacheFile, parserKey);
  const next: Record<string, Extracted> = {};
  const extracted: Extracted[] = [];
  for (const file of files) {
    const blob = modified.has(file) ? undefined : blobs.get(file);
    const key = blob === undefined ? undefined : `${file}\0${blob}`;
    let records = key === undefined ? undefined : cached[key];
    if (records === undefined) {
      let text: string;
      try {
        text = readFileSync(file, "utf8");
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") continue; // deleted from the worktree
        throw e;
      }
      records = (await parser())(file, text);
    }
    if (key !== undefined) next[key] = records;
    extracted.push(records);
  }
  if (cacheFile !== undefined) {
    try {
      writeFileSync(`${cacheFile}.${process.pid}`, JSON.stringify({ parser: parserKey, entries: next } satisfies IndexCache));
      renameSync(`${cacheFile}.${process.pid}`, cacheFile); // atomic: a reader never sees half a cache
    } catch {
      // an unwritable cache only costs the next run a full parse
    }
  }
  return {
    files: extracted.map((e) => e.file),
    symbols: extracted.flatMap((e) => e.symbols),
    problems: extracted.flatMap((e) => e.problems),
  };
}

/**
 * Files changed against `base`, plus untracked files. Every file counts as changed before the first commit.
 * owns: [[memod-index]]
 */
export function changedFiles(base: string): ReadonlySet<string> {
  const untracked = lines(git("ls-files", "--others", "--exclude-standard"));
  try {
    git("rev-parse", "--verify", "--quiet", base);
  } catch {
    return new Set(lines(git("ls-files", "--cached", "--others", "--exclude-standard")));
  }
  return new Set([...lines(git("diff", "--name-only", base)), ...untracked]);
}

/**
 * owns: [[memod-index]]
 */
export function history(): readonly CommitTouch[] {
  let log: string;
  try {
    log = git("log", "--format=@%H", "--name-only");
  } catch {
    return []; // no commits yet
  }
  return log
    .split("@")
    .filter((b) => b.trim() !== "")
    .map((b) => {
      const [sha, ...files] = lines(b);
      return { sha: sha!, files };
    });
}

