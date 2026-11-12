/**
 * module: [[memod-repo]]
 * boundary: io
 */
import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { relative, resolve } from "node:path";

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

/**
 * Reads a `<file>[:<symbol>]` command argument.
 * owns: [[memod-repo]]
 * post: an argument that names an existing path, or has no colon after its first character, is a file; else it splits at its last colon into file and symbol.
 */
export function fileAndSymbol(target: string): { readonly file: string; readonly symbol: string | undefined } {
  const colon = target.lastIndexOf(":");
  return colon > 0 && !existsSync(target) ? { file: target.slice(0, colon), symbol: target.slice(colon + 1) } : { file: target, symbol: undefined };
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
