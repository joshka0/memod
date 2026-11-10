/**
 * module: [[memod-event-log]]
 * boundary: io
 */
import { randomBytes } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { git, gitDirs, lines } from "./repo.ts";
import type { LintEvent } from "./stats.pure.ts";
import { lintSpan } from "./telemetry.pure.ts";

/**
 * verified: verify-event-log
 */
function eventLog(): string {
  return join(gitDirs().common, "memod", "events.jsonl");
}

/**
 * This worktree's memod folder (`<git dir>/memod`), apart from the clone's shared log.
 * owns: [[memod-event-log]]
 */
export function worktreeDir(): string {
  return join(gitDirs().worktree, "memod");
}

/**
 * This worktree's random id, made on its first lint run, so a worktree made again at the same path gets a new id. Call it under the lint lock.
 * owns: [[memod-event-log]]
 * verified: verify-event-log
 */
export function worktreeId(dir: string): string {
  const file = join(dir, "worktree-id");
  try {
    const id = readFileSync(file, "utf8").trim();
    if (/^[0-9a-f]{16}$/.test(id)) return id;
  } catch {
    // first run
  }
  const id = randomBytes(8).toString("hex");
  writeFileSync(`${file}.${process.pid}`, id + "\n");
  renameSync(`${file}.${process.pid}`, file); // atomic: an interrupted run never leaves an empty id
  return id;
}

const LOCK_WAIT_MS = 60_000;

/** Hides Node's one ExperimentalWarning for node:sqlite, so hook output stays clean; other warnings still print. */
function hideSqliteWarning(): void {
  const printers = process.listeners("warning");
  process.removeAllListeners("warning");
  process.on("warning", (w) => {
    if (w.name === "ExperimentalWarning" && w.message.includes("SQLite")) return;
    for (const p of printers) p(w);
  });
}

/**
 * owns: [[memod-event-log]]
 * Runs `fn` while this worktree's lint lock is held, so two lint runs in one worktree never overlap.
 * `fn` gets false when the lock could not be taken: the folder cannot be written, or another run held it for 60 s.
 * decided: one lock per worktree around the whole run, because a run that reads code, then the log, then appends can count one fix twice when another run interleaves (Quint finding F1, 2026-11-09)
 * decided: the lock is an SQLite exclusive transaction, because the OS drops its file lock when the process dies; a pid lock file needs stale-lock removal, and two runs can remove one stale lock and both proceed (model review round 5)
 * verified: verify-event-log
 */
export async function withLintLock<T>(dir: string, fn: (locked: boolean) => Promise<T>): Promise<T> {
  let db: { exec(sql: string): void; close(): void } | undefined;
  try {
    mkdirSync(dir, { recursive: true });
    hideSqliteWarning();
    const { DatabaseSync } = await import("node:sqlite");
    db = new DatabaseSync(join(dir, "lint-lock.db"), { timeout: LOCK_WAIT_MS });
    db.exec("BEGIN EXCLUSIVE"); // waits up to LOCK_WAIT_MS for another run
  } catch (e) {
    db?.close();
    db = undefined;
    console.error(`memod: this run is not logged: ${(e as Error).message}`);
  }
  try {
    return await fn(db !== undefined);
  } finally {
    db?.close(); // closing ends the transaction and drops the lock
  }
}

/**
 * owns: [[memod-event-log]]
 * verified: verify-event-log
 */
export function readEvents(): LintEvent[] {
  let text: string;
  try {
    text = readFileSync(eventLog(), "utf8");
  } catch {
    return []; // no log yet
  }
  return lines(text).flatMap((l) => {
    try {
      return [JSON.parse(l) as LintEvent];
    } catch {
      return []; // a torn line from an interrupted write
    }
  });
}

/**
 * owns: [[memod-event-log]]
 */
export function memodVersion(): string {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version?: string };
  return pkg.version ?? "unknown";
}

/**
 * Records the run locally and, when configured, in Maple. Telemetry never changes the lint result.
 * owns: [[memod-event-log]]
 * verified: verify-event-log
 */
export async function record(event: LintEvent): Promise<void> {
  try {
    mkdirSync(dirname(eventLog()), { recursive: true });
    appendFileSync(eventLog(), JSON.stringify(event) + "\n");
  } catch (e) {
    console.error(`memod: could not write the event log: ${(e as Error).message}`);
  }
  const endpoint = process.env.MEMOD_OTLP_ENDPOINT;
  if (endpoint === undefined || endpoint === "") return;
  const repo = basename(git("rev-parse", "--show-toplevel").trim());
  const body = lintSpan(event, repo, randomBytes(16).toString("hex"), randomBytes(8).toString("hex"));
  try {
    await fetch(`${endpoint.replace(/\/$/, "")}/v1/traces`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(2000),
    });
  } catch {
    // Unreachable telemetry endpoint: the local event log still holds the run.
  }
}
