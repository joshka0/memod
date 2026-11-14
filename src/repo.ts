/**
 * module: [[memod-repo]]
 * boundary: io
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { relative, resolve } from "node:path";
import { ADR_DIR, adrNumberOf } from "./adr-citations.pure.ts";

/**
 * owns: [[memod-repo]]
 */
export const SOURCE = ["*.ts", "*.tsx", "*.mts", "*.cts", "*.js", "*.jsx", "*.mjs", "*.cjs", "*.zig", "*.rs", "*.swift", "*.ex", "*.kt"];

/**
 * owns: [[memod-repo]]
 */
export function git(...args: string[]): string {
  // --no-optional-locks: memod never rewrites git's index, so its own reads do not look like a change to the worktree.
  // maxBuffer: a whole-history `git log` of a large repo exceeds the 1 MiB default.
  return execFileSync("git", ["--no-optional-locks", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 30 });
}

/**
 * owns: [[memod-repo]]
 */
export function lines(text: string): string[] {
  return text.split("\n").filter((l) => l !== "");
}

/**
 * Splits `git -z` output.
 * owns: [[memod-repo]]
 */
export function zlines(text: string): string[] {
  return text.split("\0").filter((l) => l !== "");
}

/**
 * A path as `git ls-files` prints it from the working folder, with symlinks such as macOS /var resolved.
 * owns: [[memod-repo]]
 */
export function repoPath(file: string): string {
  const real = (p: string): string => {
    try {
      return realpathSync(p);
    } catch {
      return resolve(p); // a deleted file has no real path; it has no findings either
    }
  };
  return relative(real(process.cwd()), real(file));
}

/** A colon right after a source file's extension: where a `<file>:<symbol>` argument splits. */
const AFTER_SOURCE = new RegExp(`\\.(?:${SOURCE.map((glob) => glob.slice(2)).join("|")}):`);

/**
 * Reads a `<file>[:<symbol>]` command argument.
 * owns: [[memod-repo]]
 * post: an argument that names an existing path is a file; else it splits at its first colon that follows a source file extension (`.ts:`, `.rs:`, `.swift:`, ...) into file and symbol; with no such colon it is a file.
 * post: so a file name may hold a colon (`src/odd:g.ts:target`) and a symbol may hold colons (`src/a.rs:Store::get`, `A.swift:Room.join(_:)`).
 * decided: the split follows a source extension, not the last colon, because Rust members (`Foo::new`) and Swift members (`toggle(_:client:)`) hold colons, and only a source file has symbols
 */
export function fileAndSymbol(target: string): { readonly file: string; readonly symbol: string | undefined } {
  const m = existsSync(target) ? null : AFTER_SOURCE.exec(target);
  if (m === null) return { file: target, symbol: undefined };
  const colon = m.index + m[0].length - 1;
  return { file: target.slice(0, colon), symbol: target.slice(colon + 1) };
}

/**
 * The numbers of the ADR files in `ADR_DIR` under the working folder, read from the working tree; empty when the folder does not exist.
 * owns: [[memod-repo]]
 * post: only a regular entry named `NNNN-<title>.md` counts (`adrNumberOf`); a subfolder, and anything in one, does not.
 */
export function adrNumbers(): ReadonlySet<string> {
  try {
    const numbers = readdirSync(ADR_DIR, { withFileTypes: true }).map((e) => (e.isDirectory() ? undefined : adrNumberOf(e.name)));
    return new Set(numbers.filter((n) => n !== undefined));
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return new Set(); // no ADR folder: the repo holds no ADR
    throw e;
  }
}

const gitDirsByCwd = new Map<string, { readonly worktree: string; readonly common: string }>();

/**
 * This worktree's git dir and the clone's common git dir, from one `git rev-parse` per working folder.
 * owns: [[memod-repo]]
 */
export function gitDirs(): { readonly worktree: string; readonly common: string } {
  const cwd = process.cwd();
  let dirs = gitDirsByCwd.get(cwd);
  if (dirs === undefined) {
    const [worktree, common] = lines(git("rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"));
    dirs = { worktree: worktree!, common: common! };
    gitDirsByCwd.set(cwd, dirs);
  }
  return dirs;
}
