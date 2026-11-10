/**
 * module: [[memod-repo]]
 * boundary: io
 */
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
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
  return execFileSync("git", ["--no-optional-locks", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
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
