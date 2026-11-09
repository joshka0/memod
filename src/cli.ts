/**
 * module: [[memod-cli]]
 * boundary: io
 */
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { relative, resolve } from "node:path";
import { extractRecords } from "./extract.pure.ts";
import { extractZigRecords } from "./extract-zig.pure.ts";
import { lint } from "./lint.pure.ts";
import { suggestAbstractions } from "./report.pure.ts";
import type { CommitTouch, Finding, Index, MemoRef } from "./types.ts";
import { toArchifyCandidate } from "./view.pure.ts";

const USAGE = `usage:
  memod lint [--base <ref>] [--only <file>...]
                                check owners, premises, boundaries; exit 1 on a finding
                                --only prints findings in those files; the whole repo is still indexed
  memod report                  suggest places to abstract; always exit 0
  memod view <title> <output>   print an Archify architecture candidate as JSON`;

/** Every language oxc-parser reads, plus Zig. */
const SOURCE = ["*.ts", "*.tsx", "*.mts", "*.cts", "*.js", "*.jsx", "*.mjs", "*.cjs", "*.zig"];

function git(...args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function lines(text: string): string[] {
  return text.split("\n").filter((l) => l !== "");
}

function buildIndex(): Index {
  const files = lines(git("ls-files", "--cached", "--others", "--exclude-standard", "--", ...SOURCE));
  const extracted = files.map((f) => (f.endsWith(".zig") ? extractZigRecords : extractRecords)(f, readFileSync(f, "utf8")));
  return {
    files: extracted.map((e) => e.file),
    symbols: extracted.flatMap((e) => e.symbols),
    problems: extracted.flatMap((e) => e.problems),
  };
}

/** Files changed against `base`, plus untracked files. Every file counts as changed before the first commit. */
function changedFiles(base: string): ReadonlySet<string> {
  const untracked = lines(git("ls-files", "--others", "--exclude-standard"));
  try {
    git("rev-parse", "--verify", "--quiet", base);
  } catch {
    return new Set(lines(git("ls-files", "--cached", "--others", "--exclude-standard")));
  }
  return new Set([...lines(git("diff", "--name-only", base)), ...untracked]);
}

function history(): readonly CommitTouch[] {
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

/** A path as `git ls-files` prints it from the working folder, with symlinks such as macOS /var resolved. */
function repoPath(file: string): string {
  const real = (p: string): string => {
    try {
      return realpathSync(p);
    } catch {
      return resolve(p); // a deleted file has no real path; it has no findings either
    }
  };
  return relative(real(process.cwd()), real(file));
}

function format(f: Finding): string {
  return `${f.file}:${f.line}  ${f.rule}  ${f.message}`;
}

/**
 * owns: [[memod-cli]]
 * post: `memod lint` exits 1 when there is a finding, else 0.
 * post: `memod lint --only <file>...` prints and counts only findings in those files; files may be absolute or relative to the working folder.
 * post: `memod report` prints suggestions and always exits 0.
 * post: `memod view` prints an Archify candidate and exits 0.
 * post: an unknown command prints usage and exits 2.
 */
export function main(argv: readonly string[]): number {
  const [command, ...rest] = argv;
  if (command === "lint") {
    const at = rest.indexOf("--base");
    const base = at >= 0 ? rest[at + 1] ?? "HEAD" : "HEAD";
    const onlyAt = rest.indexOf("--only");
    const only = onlyAt >= 0 ? new Set(rest.slice(onlyAt + 1).map(repoPath)) : undefined;
    // Stopgap: no fleet memory lookup for changed premises yet, so stale-premise never fires.
    // Remove when `mem` exposes superseded and stale memo refs in a parseable form.
    const changedPremises = new Set<MemoRef>();
    const findings = lint({ index: buildIndex(), changedPremises, changedFiles: changedFiles(base) }).filter(
      (f) => only === undefined || only.has(f.file),
    );
    for (const f of findings) console.log(format(f));
    return findings.length > 0 ? 1 : 0;
  }
  if (command === "report") {
    const suggestions = suggestAbstractions(buildIndex(), history());
    for (const s of suggestions) {
      console.log(`[${s.signals.join(", ")}]`);
      for (const sym of s.symbols) console.log(`  ${sym.file}:${sym.line}  ${sym.symbol}`);
      for (const e of s.evidence) console.log(`  evidence: ${e}`);
    }
    if (suggestions.length === 0) console.log("no suggestions");
    return 0;
  }
  if (command === "view" && rest.length === 2) {
    console.log(JSON.stringify(toArchifyCandidate(buildIndex(), rest[0]!, rest[1]!), null, 2));
    return 0;
  }
  console.error(USAGE);
  return 2;
}
