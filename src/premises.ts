/**
 * module: [[memod-premises]]
 * boundary: io
 * decided: memod reads memo status through `mem zoom`, because the fleet memory marks a superseded or stale item in its output and has no other parseable listing
 */
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import type { Index, MemoRef } from "./types.ts";

/** True when a `mem zoom` output marks one of the memo's items superseded or stale. */
function changedIn(zoom: string): boolean {
  const items = zoom.slice(zoom.indexOf("<items>"), zoom.indexOf("</items>"));
  return items.split("\n").some((l) => /\((superseded by [^)]*|stale: [^)]*)\)\s*$/.test(l));
}

/**
 * owns: [[memod-premises]]
 * post: the premise refs cited in `files` (by symbols or file headers) whose memo the fleet memory marks superseded or stale; one `mem zoom` per distinct ref.
 * post: when `mem` is not installed, returns no refs and prints nothing; when it fails otherwise, returns the refs it could check and prints one line on stderr.
 * decided: only premises cited in the checked files are looked up, because each lookup can take seconds and lint runs after every edit
 */
export function changedPremises(index: Index, files: ReadonlySet<string>): ReadonlySet<MemoRef> {
  const refs = new Set<MemoRef>();
  for (const s of index.symbols) if (files.has(s.file)) for (const t of s.tags) if (t.kind === "premise") refs.add(t.ref);
  for (const f of index.files) if (files.has(f.file)) for (const t of f.header?.tags ?? []) if (t.kind === "premise") refs.add(t.ref);
  const changed = new Set<MemoRef>();
  for (const ref of refs) {
    try {
      const zoom = execFileSync("mem", ["zoom", "--scope", homedir(), ref], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 15_000 });
      if (changedIn(zoom)) changed.add(ref);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return changed; // no fleet memory on this machine, as in CI
      console.error(`memod: premises not checked: ${((e as { stderr?: string }).stderr || (e as Error).message).trim().split("\n")[0]}`);
      return changed;
    }
  }
  return changed;
}
