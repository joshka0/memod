/**
 * module: [[memod-checks]]
 * boundary: io
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import type { Checks, Index } from "./types.ts";

const MANIFEST = "memod.checks.json";

/**
 * owns: [[memod-checks]]
 * post: the content of `memod.checks.json` in the working folder; no checks when the file does not exist.
 * post: throws with the file name when the file is not JSON or an entry lacks a `run` string or a `covered` map of strings.
 */
export function readChecks(): Checks {
  let text: string;
  try {
    text = readFileSync(MANIFEST, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw e;
  }
  const bad = (why: string): never => {
    throw new Error(`${MANIFEST}: ${why}`);
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    return bad((e as Error).message);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return bad("expects an object of checks");
  for (const [name, c] of Object.entries(parsed as Record<string, { run?: unknown; covered?: unknown }>)) {
    if (typeof c !== "object" || c === null || typeof c.run !== "string" || c.run === "") bad(`${name} expects a "run" command`);
    if (typeof c.covered !== "object" || c.covered === null || Object.values(c.covered).some((h) => typeof h !== "string")) bad(`${name} expects a "covered" map`);
  }
  return parsed as Checks;
}

/** The code hash of every symbol tagged `verified: <name>`, sorted by symbol id. */
function coveredBy(index: Index, name: string): Record<string, string> {
  const ids = index.symbols.filter((s) => s.codeHash !== undefined && s.tags.some((t) => t.kind === "verified" && t.check === name));
  return Object.fromEntries(ids.map((s) => [s.id, s.codeHash!] as const).sort(([a], [b]) => a.localeCompare(b)));
}

/**
 * owns: [[memod-checks]]
 * post: runs the `run` command of check `name` in the working folder, with its output on this terminal.
 * post: when the command exits 0 and the tagged code is the same before and after the run, writes the code hash of every symbol tagged `verified: <name>` as that check's `covered` map, keeps every other entry, and returns 0.
 * post: returns 1 and writes nothing when the command fails, when tagged code changed during the run, or when no symbol carries the tag; returns 2 when `memod.checks.json` holds no check `name`.
 * decided: only a passing run writes the hashes because an agent that can record without a run silences the finding, as agents did with new topics
 */
export async function verify(name: string, buildIndex: () => Promise<Index>): Promise<number> {
  const checks = readChecks();
  const check = checks[name];
  if (check === undefined) {
    console.error(`memod: ${MANIFEST} holds no check ${name}`);
    return 2;
  }
  const before = coveredBy(await buildIndex(), name);
  if (Object.keys(before).length === 0) {
    console.error(`memod: no symbol carries \`verified: ${name}\``);
    return 1;
  }
  const r = spawnSync(check.run, { shell: true, stdio: "inherit" });
  if (r.status !== 0) {
    console.error(`memod: ${name} failed (${check.run}, exit ${r.status ?? r.signal}); nothing is recorded`);
    return 1;
  }
  const after = coveredBy(await buildIndex(), name);
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    console.error(`memod: code covered by ${name} changed during the run; nothing is recorded`);
    return 1;
  }
  writeFileSync(MANIFEST, `${JSON.stringify({ ...readChecks(), [name]: { run: check.run, covered: after } }, null, 2)}\n`);
  console.log(`memod: ${name} passed; recorded ${Object.keys(after).length} symbols in ${MANIFEST}`);
  return 0;
}
