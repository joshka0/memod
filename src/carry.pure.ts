/**
 * module: [[memod-edit-carry]]
 * boundary: pure
 * imports: ./extract.pure.ts, ./graph.pure.ts, ./rust-uses.pure.ts, ./swift-uses.pure.ts, ./types.ts
 */
import type { Extracted } from "./extract.pure.ts";
import { symbolResolver } from "./graph.pure.ts";
import { rustUses } from "./rust-uses.pure.ts";
import { swiftUses } from "./swift-uses.pure.ts";
import type { FileRecord, Index, SymbolId, SymbolRecord, Tag } from "./types.ts";

export type CarryTagKind = "decided" | "premise" | "verified";

export interface CarryRange {
  readonly startLine: number;
  readonly endLine: number;
}

export interface CarryTarget {
  readonly file: string;
  /** Optional symbol name inside `file` to scope direct + 1-hop lookup. */
  readonly symbol?: string;
  /** Optional 1-based inclusive line range edited inside `file`. */
  readonly range?: CarryRange;
}

export interface CarryEntry {
  /** `direct` for the edited file or its symbols; `uses` for a 1-hop dependency it uses; `used-by` for a 1-hop caller. */
  readonly relation: "direct" | "uses" | "used-by";
  readonly file: string;
  /** Symbol name, or undefined for a file header tag. */
  readonly symbol: string | undefined;
  readonly kind: CarryTagKind;
  readonly text: string;
}

export interface ClaudeHookInput {
  readonly filePath: string;
  readonly sessionId: string | undefined;
  readonly symbol: string | undefined;
  readonly range: CarryRange | undefined;
}

export interface CarrySessionState {
  readonly version: 1;
  /** session_id -> normalized repo-relative file paths already carried in this session. */
  readonly sessions: Readonly<Record<string, readonly string[]>>;
}

/**
 * Hard byte cap for the formatted `additionalContext` carry block.
 * owns: [[memod-edit-carry]]
 * decided: hard-cap carry context at 500 UTF-8 bytes because PostToolUse context runs inline during editing and must stay compact rather than bloating the window
 */
export const CARRY_MAX_BYTES = 500;

const DEFAULT_MAX_SESSIONS = 64;
const ENCODER = new TextEncoder();
const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const RELATION_RANK: Readonly<Record<CarryEntry["relation"], number>> = {
  direct: 0,
  uses: 1,
  "used-by": 2,
};

const KIND_RANK: Readonly<Record<CarryTagKind, number>> = {
  verified: 0,
  premise: 1,
  decided: 2,
};

/**
 * Normalizes a repo-relative file path to POSIX form for session deduplication and index lookup.
 * owns: [[memod-edit-carry]]
 */
export function normalizeCarryFile(file: string): string {
  let out = file.replace(/\\/g, "/").replace(/\/+/g, "/");
  while (out.startsWith("./")) out = out.slice(2);
  return out;
}

function positiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : undefined;
}

function parseRange(toolInput: Record<string, unknown>): CarryRange | undefined {
  const raw = toolInput.range;
  if (typeof raw === "object" && raw !== null) {
    const r = raw as Record<string, unknown>;
    const start = positiveInt(r.startLine ?? r.start_line);
    const end = positiveInt(r.endLine ?? r.end_line) ?? start;
    if (start !== undefined && end !== undefined) return { startLine: Math.min(start, end), endLine: Math.max(start, end) };
  }
  const start = positiveInt(toolInput.start_line ?? toolInput.startLine ?? toolInput.line);
  if (start === undefined) return undefined;
  const end = positiveInt(toolInput.end_line ?? toolInput.endLine) ?? start;
  return { startLine: Math.min(start, end), endLine: Math.max(start, end) };
}

/**
 * Parses Claude Code PostToolUse hook JSON from stdin into a file path, optional session id, and optional symbol/range scope.
 * owns: [[memod-edit-carry]]
 * post: returns undefined when `raw` is not JSON or lacks a non-empty `tool_input.file_path` string.
 * post: `sessionId` is trimmed and undefined when absent or blank.
 */
export function parseClaudeHookInput(raw: string): ClaudeHookInput | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const payload = parsed as Record<string, unknown>;
  const toolInput = payload.tool_input;
  if (typeof toolInput !== "object" || toolInput === null || Array.isArray(toolInput)) return undefined;
  const input = toolInput as Record<string, unknown>;
  if (typeof input.file_path !== "string" || input.file_path === "") return undefined;
  const rawSession = typeof payload.session_id === "string" ? payload.session_id.trim() : "";
  const rawSymbol = typeof input.symbol === "string" ? input.symbol.trim() : "";
  return {
    filePath: input.file_path,
    sessionId: rawSession === "" ? undefined : rawSession,
    symbol: rawSymbol === "" ? undefined : rawSymbol,
    range: parseRange(input),
  };
}

/**
 * Parses the local session deduplication state file; returns an empty v1 state on missing, empty or malformed input.
 * owns: [[memod-edit-carry]]
 */
export function parseCarrySessionState(raw: string | undefined): CarrySessionState {
  if (raw === undefined || raw.trim() === "") return { version: 1, sessions: {} };
  try {
    const parsed = JSON.parse(raw) as { version?: unknown; sessions?: unknown };
    if (typeof parsed !== "object" || parsed === null || parsed.version !== 1) return { version: 1, sessions: {} };
    if (typeof parsed.sessions !== "object" || parsed.sessions === null || Array.isArray(parsed.sessions)) return { version: 1, sessions: {} };
    const sessions: Record<string, readonly string[]> = {};
    for (const [k, v] of Object.entries(parsed.sessions as Record<string, unknown>)) {
      if (k.trim() === "" || !Array.isArray(v)) continue;
      const files = [...new Set(v.filter((x): x is string => typeof x === "string" && x !== "").map(normalizeCarryFile))];
      if (files.length > 0) sessions[k] = files;
    }
    return { version: 1, sessions };
  } catch {
    return { version: 1, sessions: {} };
  }
}

/**
 * Checks whether `(sessionId, file)` is the first edit to `file` in `sessionId` and returns the updated bounded session state.
 * owns: [[memod-edit-carry]]
 * post: when `sessionId` is undefined or blank, returns `firstEdit: false` and leaves `state` unchanged.
 * post: when `(sessionId, normalizedFile)` was already seen, returns `firstEdit: false` and leaves `state` unchanged.
 * post: otherwise returns `firstEdit: true` with `normalizedFile` recorded under `sessionId`, keeping at most `maxSessions` most-recent sessions.
 */
export function recordCarrySession(
  state: CarrySessionState,
  sessionId: string | undefined,
  file: string,
  maxSessions = DEFAULT_MAX_SESSIONS,
): { readonly firstEdit: boolean; readonly state: CarrySessionState } {
  const sid = sessionId?.trim() ?? "";
  if (sid === "") return { firstEdit: false, state };
  const normalized = normalizeCarryFile(file);
  const existing = state.sessions[sid] ?? [];
  if (existing.includes(normalized)) return { firstEdit: false, state };
  const entries = Object.entries(state.sessions).filter(([k]) => k !== sid);
  entries.push([sid, [...existing, normalized]]);
  const limit = Math.max(1, maxSessions);
  const bounded = entries.length > limit ? entries.slice(entries.length - limit) : entries;
  return { firstEdit: true, state: { version: 1, sessions: Object.fromEntries(bounded) } };
}

/**
 * Reconstructs a full `Index` from warm `index-cache.json` entries plus freshly parsed file overrides (such as the edited file).
 * owns: [[memod-edit-carry]]
 * post: each file path appears at most once; `overrides` replace any cached entry with the same `file.file`.
 * post: `symbols` holds top-level records (`member !== true`) and `members` holds container members (`member === true`).
 */
export function indexFromCacheEntries(entries: Readonly<Record<string, Extracted>>, overrides: readonly Extracted[] = []): Index {
  const byFile = new Map<string, Extracted>();
  for (const record of Object.values(entries)) {
    if (record?.file?.file !== undefined) byFile.set(record.file.file, record);
  }
  for (const record of overrides) {
    byFile.set(record.file.file, record);
  }
  const ordered = [...byFile.values()].sort((a, b) => byString(a.file.file, b.file.file));
  const all = ordered.flatMap((e) => e.symbols);
  return {
    files: ordered.map((e) => e.file),
    symbols: all.filter((s) => s.member !== true),
    members: all.filter((s) => s.member === true),
    problems: ordered.flatMap((e) => e.problems),
  };
}

function tagCarry(t: Tag): { readonly kind: CarryTagKind; readonly text: string } | undefined {
  switch (t.kind) {
    case "decided":
      return { kind: "decided", text: `${t.what} because ${t.because}` };
    case "premise":
      return { kind: "premise", text: t.ref };
    case "verified":
      return { kind: "verified", text: t.check };
    default:
      return undefined;
  }
}

function pushTagEntries(
  out: CarryEntry[],
  relation: CarryEntry["relation"],
  file: string,
  symbol: string | undefined,
  tags: readonly Tag[],
): void {
  for (const t of tags) {
    const item = tagCarry(t);
    if (item !== undefined) out.push({ relation, file, symbol, kind: item.kind, text: item.text });
  }
}

/**
 * Collects deduplicated `decided:`, `premise:`, and `verified:` entries on the edited file (or scoped symbol/range) and its 1-hop `uses` neighbors.
 * owns: [[memod-edit-carry]]
 * post: only `decided`, `premise`, and `verified` tags are collected; `owns`, `pre`, `post`, `module`, `boundary`, and `imports` tags are ignored.
 * post: 1-hop neighbors cover both outgoing (`target -> neighbor`) and incoming (`neighbor -> target`) `uses` edges, never 2-hop edges.
 * post: duplicate `(kind, text)` entries are deduplicated, keeping the highest-priority carrier (`direct`, then `uses`, then `used-by`).
 * post: sorted deterministically by relation priority, tag kind priority (`verified`, `premise`, `decided`), file, symbol, and text.
 */
export function carryItems(index: Index, target: CarryTarget): readonly CarryEntry[] {
  const targetFile = normalizeCarryFile(target.file);
  const allSymbols = [...index.symbols, ...index.members];
  const byId = new Map<SymbolId, SymbolRecord[]>();
  for (const s of allSymbols) {
    const list = byId.get(s.id);
    if (list === undefined) byId.set(s.id, [s]);
    else list.push(s);
  }
  const filesByPath = new Map<string, FileRecord>(index.files.map((f) => [f.file, f]));
  const fileSymbols = allSymbols.filter((s) => s.file === targetFile);

  let scopedSymbols: readonly SymbolRecord[];
  let includeHeader: boolean;
  if (target.symbol !== undefined) {
    scopedSymbols = fileSymbols.filter((s) => s.symbol === target.symbol);
    includeHeader = false;
  } else if (target.range !== undefined) {
    const start = Math.min(target.range.startLine, target.range.endLine);
    const end = Math.max(target.range.startLine, target.range.endLine);
    scopedSymbols = fileSymbols.filter((s) => s.line <= end && s.endLine >= start);
    includeHeader = start <= 1;
  } else {
    scopedSymbols = fileSymbols;
    includeHeader = true;
  }

  const raw: CarryEntry[] = [];
  if (includeHeader) {
    const headerTags = filesByPath.get(targetFile)?.header?.tags;
    if (headerTags !== undefined) pushTagEntries(raw, "direct", targetFile, undefined, headerTags);
  }
  for (const s of scopedSymbols) pushTagEntries(raw, "direct", s.file, s.symbol, s.tags);

  const targetIds = new Set(scopedSymbols.map((s) => s.id));
  const usesIds = new Set<SymbolId>();
  const usedByIds = new Set<SymbolId>();

  if (targetIds.size > 0) {
    if (targetFile.endsWith(".rs")) {
      for (const [from, to] of rustUses(index.files)) {
        if (targetIds.has(from) && !targetIds.has(to)) usesIds.add(to);
        if (targetIds.has(to) && !targetIds.has(from)) usedByIds.add(from);
      }
    } else if (targetFile.endsWith(".swift")) {
      for (const [from, to] of swiftUses(index.files)) {
        if (targetIds.has(from) && !targetIds.has(to)) usesIds.add(to);
        if (targetIds.has(to) && !targetIds.has(from)) usedByIds.add(from);
      }
    } else {
      const resolve = symbolResolver(index);
      for (const s of allSymbols) {
        if (s.refs === undefined || s.refs.length === 0) continue;
        if (targetIds.has(s.id)) {
          for (const ref of s.refs) {
            const to = resolve(s.file, ref);
            if (to !== undefined && !targetIds.has(to)) usesIds.add(to);
          }
        } else {
          for (const ref of s.refs) {
            if (ref.specifier === undefined && s.file !== targetFile) continue;
            const to = resolve(s.file, ref);
            if (to !== undefined && targetIds.has(to)) usedByIds.add(s.id);
          }
        }
      }
    }
  }

  for (const id of usesIds) usedByIds.delete(id);

  const neighborHeaderFiles = new Map<string, "uses" | "used-by">();
  for (const [relation, ids] of [
    ["uses", usesIds],
    ["used-by", usedByIds],
  ] as const) {
    for (const id of ids) {
      for (const s of byId.get(id) ?? []) {
        pushTagEntries(raw, relation, s.file, s.symbol, s.tags);
        if (s.file !== targetFile && !neighborHeaderFiles.has(s.file)) neighborHeaderFiles.set(s.file, relation);
      }
    }
  }
  for (const [neighborFile, relation] of neighborHeaderFiles) {
    const headerTags = filesByPath.get(neighborFile)?.header?.tags;
    if (headerTags !== undefined) pushTagEntries(raw, relation, neighborFile, undefined, headerTags);
  }

  raw.sort(
    (a, b) =>
      RELATION_RANK[a.relation] - RELATION_RANK[b.relation] ||
      KIND_RANK[a.kind] - KIND_RANK[b.kind] ||
      byString(a.file, b.file) ||
      byString(a.symbol ?? "", b.symbol ?? "") ||
      byString(a.text, b.text),
  );

  const seen = new Set<string>();
  const deduped: CarryEntry[] = [];
  for (const entry of raw) {
    const key = `${entry.kind}\0${entry.text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(entry);
  }
  return deduped;
}

/** UTF-8 byte length of `text`. */
function utf8Bytes(text: string): number {
  return ENCODER.encode(text).length;
}

/** Truncates `text` to at most `maxBytes` UTF-8 bytes without splitting a Unicode code point. */
function truncateUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  if (utf8Bytes(text) <= maxBytes) return text;
  if (maxBytes <= 3) return ".".repeat(maxBytes);
  const limit = maxBytes - 3;
  let out = "";
  let used = 0;
  for (const ch of text) {
    const bytes = utf8Bytes(ch);
    if (used + bytes > limit) break;
    out += ch;
    used += bytes;
  }
  return `${out}...`;
}

function formatEntryLine(targetFile: string, e: CarryEntry): string {
  let label: string;
  if (e.relation === "direct") {
    label = e.symbol ?? "header";
  } else {
    const loc = e.symbol === undefined ? e.file : e.file === targetFile ? e.symbol : `${e.file}#${e.symbol}`;
    label = `${e.relation} ${loc}`;
  }
  return `- ${e.kind} [${label}]: ${e.text}`;
}

/**
 * Formats collected carry entries into a compact `additionalContext` block bounded to at most `maxBytes` UTF-8 bytes.
 * owns: [[memod-edit-carry]]
 * post: returns `""` when `entries` is empty or `maxBytes <= 0`.
 * post: the UTF-8 byte length of the returned string is never greater than `maxBytes`.
 * post: when one or more entries are omitted to stay within `maxBytes`, ends with `(+N more; run \`memod history <file>\`)`.
 */
export function formatCarry(file: string, entries: readonly CarryEntry[], maxBytes = CARRY_MAX_BYTES): string {
  if (entries.length === 0 || maxBytes <= 0) return "";
  const targetFile = normalizeCarryFile(file);
  const header = `memod carry (${targetFile}):`;
  const trailer = (n: number) => `(+${n} more; run \`memod history ${targetFile}\`)`;

  const lines: string[] = [header];
  let usedBytes = utf8Bytes(header);
  if (usedBytes > maxBytes) return truncateUtf8(header, maxBytes);

  for (let i = 0; i < entries.length; i++) {
    const remainingAfter = entries.length - (i + 1);
    const trailerText = remainingAfter > 0 ? trailer(remainingAfter) : "";
    const trailerBytes = remainingAfter > 0 ? 1 + utf8Bytes(trailerText) : 0;
    const line = formatEntryLine(targetFile, entries[i]!);
    const lineBytes = 1 + utf8Bytes(line);

    if (usedBytes + lineBytes + trailerBytes <= maxBytes) {
      lines.push(line);
      usedBytes += lineBytes;
      continue;
    }

    if (i === 0) {
      const avail = maxBytes - usedBytes - 1 - trailerBytes;
      if (avail >= 16) {
        lines.push(truncateUtf8(line, avail));
        if (remainingAfter > 0) lines.push(trailerText);
        return lines.join("\n");
      }
      return truncateUtf8(`${header}\n${trailer(entries.length)}`, maxBytes);
    }

    lines.push(trailer(entries.length - i));
    return lines.join("\n");
  }

  return lines.join("\n");
}

/**
 * Collects and formats carry context for an edited target from `index`.
 * owns: [[memod-edit-carry]]
 * post: returns `""` when neither the target nor its 1-hop `uses` neighbors carry any `decided:`, `premise:`, or `verified:` tag.
 */
export function buildCarryContext(index: Index, target: CarryTarget, maxBytes = CARRY_MAX_BYTES): string {
  return formatCarry(target.file, carryItems(index, target), maxBytes);
}
