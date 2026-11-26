/**
 * module: [[memod-index]]
 * boundary: io
 */
import { createHash } from "node:crypto";
import { readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { copyFolders, inCopy } from "./copies.pure.ts";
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
    const [{ extractRecords }, { extractZigRecords }, { extractRustRecords }, { extractSwiftRecords }, { extractElixirRecords }, { extractKotlinRecords }] = await Promise.all([
      import("./extract.pure.ts"),
      import("./extract-zig.pure.ts"),
      import("./extract-rust.pure.ts"),
      import("./extract-swift.pure.ts"),
      import("./extract-elixir.pure.ts"),
      import("./extract-kotlin.pure.ts"),
    ]);
    const readers: Readonly<Record<string, (file: string, text: string) => Extracted>> = { zig: extractZigRecords, rs: extractRustRecords, swift: extractSwiftRecords, ex: extractElixirRecords, kt: extractKotlinRecords };
    loadedParser = (f, t) => (readers[f.slice(f.lastIndexOf(".") + 1)] ?? extractRecords)(f, t);
  }
  return loadedParser;
}

/** The modules whose code decides the records of a file; the cache key holds their hash. */
const PARSER_MODULES = ["extract.pure", "symbol-refs.pure", "extract-zig.pure", "extract-rust.pure", "rust-names.pure", "extract-swift.pure", "swift-names.pure", "extract-elixir.pure", "elixir-scan.pure", "extract-kotlin.pure", "line-reader.pure", "tags.pure"];

let cachedParserId: string | undefined;

/**
 * Hash of the modules that make records and the oxc-parser version, so records made by another parser are never reused.
 * owns: [[memod-index]]
 */
export function parserId(): string {
  if (cachedParserId === undefined) {
    const self = fileURLToPath(import.meta.url);
    const ext = self.slice(self.lastIndexOf(".")); // .ts from src, .js from dist
    const hash = createHash("sha256");
    for (const m of PARSER_MODULES) hash.update(m).update(readFileSync(join(dirname(self), m + ext)));
    hash.update(readFileSync(createRequire(import.meta.url).resolve("oxc-parser/package.json")));
    cachedParserId = hash.digest("hex").slice(0, 16);
  }
  return cachedParserId;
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

/** Size, change times and inode of each file, read without opening it; a missing file gives "gone". */
function stamps(files: readonly string[]): string[] {
  return files.map((f) => {
    try {
      const s = statSync(f, { bigint: true });
      return `${s.size}:${s.mtimeNs}:${s.ctimeNs}:${s.ino}`;
    } catch {
      return "gone";
    }
  });
}

/**
 * owns: [[memod-index]]
 * Indexes every source file in the worktree, except the files of a copied app (`memod.copyOf` in its package.json). Records with `member: true` go to `members`, every other record to `symbols`. With `cacheDir`, a tracked file that git reports unchanged against its index entry reuses the records cached for its path and blob id; every other file is read and parsed. A tracked file deleted from the worktree is left out.
 * post: `stable` is false when, while the index was built, a listed file changed or vanished, a file appeared in or vanished from a folder that holds a listed file or one of their parent folders, an untracked source file appeared or vanished, or git's index changed; the index may then mix two states of the worktree, and the cache is not written.
 * decided: compare file metadata before and after because reading every file at once is impossible, and a mixed index can count a resolution with no fix (Quint finding F4, 2026-11-09)
 * decided: the cache is keyed by git blob id, not by size and mtime, because git's index detects same-size edits within one clock tick; a stale record would count a resolution with no fix (2026-11-09)
 * verified: verify-event-log
 */
export async function buildIndex(cacheDir?: string): Promise<{ readonly index: Index; readonly stable: boolean }> {
  const gitIndex = resolve(git("rev-parse", "--git-path", "index").trim()); // honours GIT_INDEX_FILE
  const indexBefore = stamps([gitIndex]); // before listing: staging during the run changes it
  const blobs = new Map<string, string>();
  const flagged = new Set<string>();
  for (const l of zlines(git("ls-files", "-z", "--stage", "-v", "--", ...SOURCE))) {
    const tab = l.indexOf("\t");
    const [tag, mode, blob] = l.slice(0, tab).split(" "); // `<tag> <mode> <blob> <stage>`; a conflicted path is also in `modified`
    const file = l.slice(tab + 1);
    blobs.set(file, blob!);
    // Reread, never cache: assume-unchanged (lowercase tag) and skip-worktree (S) entries, which git does not compare, and
    // symlinks or submodules, whose blob is not the content memod reads.
    if (tag !== "H" || (mode !== "100644" && mode !== "100755")) flagged.add(file);
  }
  const untracked = () => zlines(git("ls-files", "-z", "--others", "--exclude-standard", "--", ...SOURCE));
  const others = untracked();
  const copies = copyFolders(
    zlines(git("ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "package.json", "*/package.json")).flatMap((path) => {
      try {
        return [{ path, text: readFileSync(path, "utf8") }];
      } catch {
        return []; // deleted from the worktree
      }
    }),
  );
  const files = [...blobs.keys(), ...others].filter((f) => !inCopy(f, copies));
  // A file created or deleted changes its folder's stamp, so a source file that comes and goes during the run is seen.
  const folders = new Set<string>(["."]);
  for (const f of files) for (let d = dirname(f); d !== "." && !folders.has(d); d = dirname(d)) folders.add(d);
  const watched = [...files, ...folders];
  const before = stamps(watched);
  // Listed again after stamping: a file created between the first listing and the stamps is in this list; one created later changes a folder stamp.
  const othersStamped = untracked();
  // diff-files never rewrites git's index, unlike `git diff`; a file whose index stat data is stale counts as modified and is reread.
  const modified = new Set(zlines(git("diff-files", "-z", "--relative", "--name-only", "--", ...SOURCE)));
  const cacheFile = cacheDir === undefined ? undefined : join(cacheDir, "index-cache.json");
  const parserKey = cacheFile === undefined ? "" : parserId();
  const cached = cacheFile === undefined ? {} : readCache(cacheFile, parserKey);
  const next: Record<string, Extracted> = {};
  const extracted: Extracted[] = [];
  for (const file of files) {
    const blob = modified.has(file) || flagged.has(file) ? undefined : blobs.get(file);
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
  const all = extracted.flatMap((e) => e.symbols);
  const index = {
    files: extracted.map((e) => e.file),
    symbols: all.filter((s) => s.member !== true),
    members: all.filter((s) => s.member === true),
    problems: extracted.flatMap((e) => e.problems),
  };
  const after = stamps(watched);
  const stable =
    before.every((stamp, i) => stamp === after[i]) &&
    stamps([gitIndex])[0] === indexBefore[0] &&
    othersStamped.join("\0") === others.join("\0") &&
    untracked().join("\0") === others.join("\0");
  if (cacheFile !== undefined && stable) {
    try {
      writeFileSync(`${cacheFile}.${process.pid}`, JSON.stringify({ parser: parserKey, entries: next } satisfies IndexCache));
      renameSync(`${cacheFile}.${process.pid}`, cacheFile); // atomic: a reader never sees half a cache
    } catch {
      // an unwritable cache only costs the next run a full parse
    }
  }
  return { index, stable };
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

