/**
 * module: [[memod-edit-carry]]
 * boundary: io
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { buildCarryContext, CARRY_MAX_BYTES, indexFromCacheEntries, normalizeCarryFile, parseCarrySessionState, recordCarrySession, type CarrySessionState, type CarryTarget } from "./carry.pure.ts";
import type { Extracted } from "./extract.pure.ts";
import { resolveImport } from "./imports.pure.ts";
import { parser, parserId, readCache } from "./index-build.ts";
import { SOURCE } from "./repo.ts";

const SESSIONS_FILE = "carry-sessions.json";
const isSource = (file: string): boolean => SOURCE.some((glob) => file.endsWith(glob.slice(1)));

function readSessions(stateFile: string): CarrySessionState {
  try {
    return parseCarrySessionState(readFileSync(stateFile, "utf8"));
  } catch {
    return { version: 1, sessions: {} };
  }
}

function writeSessions(dir: string, stateFile: string, state: CarrySessionState): void {
  const tmp = `${stateFile}.${process.pid}`;
  const body = JSON.stringify(state);
  try {
    writeFileSync(tmp, body);
    renameSync(tmp, stateFile);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") {
      try {
        mkdirSync(dir, { recursive: true });
        writeFileSync(tmp, body);
        renameSync(tmp, stateFile);
      } catch {
        // Advisory hook: an unwritable state folder never breaks editing.
      }
    }
    // Advisory hook: an unwritable state folder never breaks editing.
  }
}

async function parseIfPresent(file: string): Promise<Extracted | undefined> {
  if (!isSource(file) || !existsSync(file)) return undefined;
  try {
    const text = readFileSync(file, "utf8");
    return (await parser())(file, text);
  } catch {
    return undefined;
  }
}

/**
 * Loads the warm index cache (`<dir>/index-cache.json`), patches in the edited file if absent from cache, and returns the compact carry block on the first edit to `(sessionId, target.file)`.
 * owns: [[memod-edit-carry]]
 * post: returns `""` when `sessionId` is absent, when `(sessionId, target.file)` was already carried in this worktree, when `target.file` escapes the repo root, or when no carry tags exist on the file or its 1-hop `uses` neighbors.
 * post: spawns zero subprocesses and performs no network, embedding, or `relate` calls.
 * decided: parse `target.file` (and any uncached relative import) only when absent from `index-cache.json` because `buildIndex` omits modified/untracked files from the cache while already having loaded `parser()` in memory
 */
export async function warmCarryContext(
  dir: string,
  target: CarryTarget,
  sessionId: string | undefined,
  maxBytes = CARRY_MAX_BYTES,
): Promise<string> {
  if (sessionId === undefined || sessionId.trim() === "") return "";
  const normalized = normalizeCarryFile(target.file);
  if (normalized === "" || normalized.startsWith("../") || normalized === ".." || isAbsolute(normalized)) return "";

  const stateFile = join(dir, SESSIONS_FILE);
  const { firstEdit, state: nextState } = recordCarrySession(readSessions(stateFile), sessionId, normalized);
  if (!firstEdit) return "";

  const entries = readCache(join(dir, "index-cache.json"), parserId());
  const cachedByFile = new Map<string, Extracted>();
  for (const record of Object.values(entries)) {
    if (record?.file?.file !== undefined) cachedByFile.set(record.file.file, record);
  }

  const overrides: Extracted[] = [];
  let targetRecord = cachedByFile.get(normalized);
  if (targetRecord === undefined) {
    targetRecord = await parseIfPresent(normalized);
    if (targetRecord !== undefined) overrides.push(targetRecord);
  }
  if (targetRecord !== undefined) {
    for (const imp of targetRecord.file.imports) {
      const dep = resolveImport(normalized, imp.specifier);
      if (dep !== undefined && dep !== normalized && !cachedByFile.has(dep) && !dep.startsWith("../")) {
        const depRecord = await parseIfPresent(dep);
        if (depRecord !== undefined) {
          overrides.push(depRecord);
          cachedByFile.set(dep, depRecord);
        }
      }
    }
  }

  const index = indexFromCacheEntries(entries, overrides);
  const context = buildCarryContext(index, { ...target, file: normalized }, maxBytes);
  writeSessions(dir, stateFile, nextState);
  return context;
}
