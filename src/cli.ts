/**
 * module: [[memod-cli]]
 * boundary: io
 */
import { readFileSync } from "node:fs";
import { warmCarryContext } from "./carry.ts";
import { parseClaudeHookInput } from "./carry.pure.ts";
import { memodVersion, readEvents, record, withLintLock, worktreeDir, worktreeId } from "./event-log.ts";
import { codeGraph, dependents, findSymbol, findTarget, importPath, symbolUsers } from "./graph.pure.ts";
import { commitChanges, historyCommand } from "./history-command.ts";
import { buildIndex, changedFiles, history } from "./index-build.ts";
import { readChecks, verify } from "./checks.ts";
import { changedPremises } from "./premises.ts";
import { isFillerTopic, lint, requiresTags } from "./lint.pure.ts";
import { suggestAbstractions } from "./report.pure.ts";
import { adrNumbers, fileAndSymbol, git, lines, repoPath, SOURCE } from "./repo.ts";
import { carriedFindings, previousFindings, resolveFindings, summarize } from "./stats.pure.ts";
import type { Checks, Finding, Index } from "./types.ts";
import type { Graph } from "./graph.pure.ts";
import { toArchifyCandidate } from "./view.pure.ts";

const USAGE = `usage:
  memod lint [--base <ref>] [--only <file>...]
                                check owners, premises, boundaries; exit 1 on a finding
                                --only prints findings in those files; the whole repo is still indexed
  memod report                  suggest places to abstract; always exit 0
  memod view <title> <output>   print an Archify architecture candidate as JSON
  memod graph [--history]       print the code graph as JSON: file, topic, package, symbol, decision, check and memo
                                nodes; imports, owns, uses, decided, verified and premise edges
                                --history adds commit nodes and changes edges to the files and symbols each commit shaped
  memod uses <file|topic>       list every file that imports the file, or an owner of the topic, directly or through
                                other files, with the number of import steps; exit 1 when the target is unknown
  memod uses <file>:<symbol>    list every symbol whose code uses the symbol, directly or through other symbols, with
                                the number of steps; TypeScript, JavaScript, Rust and Swift only; exit 1 when the target
                                is unknown
  memod path <from> <to>        print one shortest chain of files from <from> to <to>, each importing the next;
                                exit 1 when a file is unknown or <from> does not reach <to>
  memod history <file>[:<symbol>]
                                show the commits that shaped it, their tag changes and memos
  memod stats                   summarize this clone's lint event log
  memod topics                  list every topic and the symbols that own it
  memod verify <check>          run a formal check from memod.checks.json; when it passes, record the code it covers
  memod hook claude             Claude Code PostToolUse hook: report findings in the edited file; always exit 0
  memod hook pre-commit         git pre-commit hook: exit 1 on a finding in a staged source file

Each lint run appends an event to <git common dir>/memod/events.jsonl.
Lint runs in one worktree wait for each other.
Set MEMOD_OTLP_ENDPOINT (for example http://100.103.21.53:4318) to also send one span per run.`;

/** Every language oxc-parser reads, plus Zig. */
function percent(x: number | undefined): string {
  return x === undefined ? "n/a" : `${Math.round(x * 100)}%`;
}

function format(f: Finding): string {
  return `${f.file}:${f.line}  ${f.rule}  ${f.message}`;
}

/**
 * Tells an agent how to choose a topic, when a finding asks it to name one.
 * decided: the hooks explain what a shared topic means and name \`memod topics\` because an agent that sees only the finding names the symbol in its own folder, and then no duplicate is found (recall bench on kemdash, 2026-11-10: 0 of 54 planted duplicates caught from the bare hook text, also with a topic list; 11 of 12 with this procedure)
 */
function topicHelp(findings: readonly Finding[]): string {
  if (!findings.some((f) => f.rule === "untagged-export" || f.rule === "filler-topic")) return "";
  return `How to name a topic: a topic names one behavior, not one symbol or folder. Two exports in different files with the same topic are flagged as duplicate owners, so share a topic only when the two really implement the same behavior.
1. Run \`node_modules/.bin/memod topics\` to read the existing topics and their owners.
2. For each export, read what it does. When an existing export does the same job, use its topic, or import that export instead of keeping a copy. A function that merely resembles one, or works in the same area, is different: write a new topic in the style of the existing ones.
`;
}

/**
 * One lint run under the worktree lock: index, lint, and append the run to the event log.
 * verified: verify-event-log
 */
async function runLint(base: string, only: ReadonlySet<string> | undefined): Promise<readonly Finding[]> {
  const dir = worktreeDir();
  return withLintLock(dir, async (locked) => {
    const started = performance.now();
    const { index, stable } = await buildIndex(locked ? dir : undefined);
    const changed = only === undefined ? changedFiles(base) : new Set([...changedFiles(base), ...only]);
    let checks: Checks = {};
    const manifest: Finding[] = [];
    try {
      checks = readChecks();
    } catch (e) {
      manifest.push({ rule: "malformed-tag", file: "memod.checks.json", line: 1, message: (e as Error).message });
    }
    const findings = [
      ...manifest,
      ...lint({ index, changedPremises: changedPremises(index, only ?? changed), changedFiles: changed, checks, adrNumbers: adrNumbers() }).filter(
        (f) => only === undefined || only.has(f.file),
      ),
    ];
    const scope = only === undefined ? index.files.map((f) => f.file) : [...only];
    const inScope = new Set(scope);
    const exported = index.symbols.filter((s) => s.exported && s.typeOnly !== true && inScope.has(s.file) && requiresTags(s.file));
    if (!locked) return findings;
    if (!stable) {
      console.error("memod: this run is not logged: files changed while it read them");
      return findings;
    }
    const worktree = worktreeId(dir);
    const previous = previousFindings(readEvents(), scope, worktree, only === undefined);
    await record({
      at: new Date().toISOString(),
      memodVersion: memodVersion(),
      worktree,
      scope,
      wholeRepo: only === undefined,
      durationMs: Math.round(performance.now() - started),
      findings,
      carried: carriedFindings(previous, findings, index),
      resolved: resolveFindings(previous, findings, index),
      exports: exported.length,
      tagged: exported.filter((s) => s.tags.some((t) => t.kind === "owns" && !isFillerTopic(s.file, s.symbol, t.topic))).length,
    });
    return findings;
  });
}

const isSource = (file: string): boolean => SOURCE.some((glob) => file.endsWith(glob.slice(1)));

/**
 * Claude Code PostToolUse hook: lints the edited file, carries 1-hop `decided:`/`premise:`/`verified:` context on the first edit to a file in a session, and hands the result to the agent as additional context.
 * decided: the edit hook only advises because code is often untagged in the middle of an edit, and a blocking hook teaches agents to write filler tags
 */
async function claudeHook(): Promise<number> {
  let raw: string;
  try {
    raw = readFileSync(0, "utf8");
  } catch {
    return 0; // advisory hook: unreadable input means nothing to check
  }
  const parsed = parseClaudeHookInput(raw);
  if (parsed === undefined) return 0;
  const file = parsed.filePath;
  if (!isSource(file) || file.includes("/node_modules/")) return 0;
  try {
    process.chdir(process.env.CLAUDE_PROJECT_DIR ?? process.cwd());
    const relFile = repoPath(file);
    const findings = await runLint("HEAD", new Set([relFile]));
    const carry =
      parsed.sessionId === undefined
        ? ""
        : await warmCarryContext(
            worktreeDir(),
            {
              file: relFile,
              ...(parsed.symbol === undefined ? {} : { symbol: parsed.symbol }),
              ...(parsed.range === undefined ? {} : { range: parsed.range }),
            },
            parsed.sessionId,
          );
    const parts: string[] = [];
    if (findings.length > 0) {
      parts.push(`memod lint found problems in ${file}. Fix them before you finish:\n${findings.map(format).join("\n")}\n${topicHelp(findings)}`);
    }
    if (carry !== "") parts.push(carry);
    if (parts.length > 0) {
      const context = parts.length === 1 ? parts[0]! : `${parts[0]!.trimEnd()}\n\n${parts[1]!}`;
      console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: context } }));
    }
  } catch (e) {
    console.error(`memod edit hook failed: ${(e as Error).message}`);
  }
  return 0;
}

/** git pre-commit hook: blocks the commit on a finding in a staged source file. Lint reads the working tree, not the staged copy. */
async function preCommitHook(): Promise<number> {
  process.chdir(git("rev-parse", "--show-toplevel").trim());
  const staged = lines(git("diff", "--cached", "--name-only", "--diff-filter=ACMR", "--", ...SOURCE));
  if (staged.length === 0) return 0;
  const findings = await runLint("HEAD", new Set(staged));
  for (const f of findings) console.log(format(f));
  if (findings.length === 0) return 0;
  process.stderr.write(topicHelp(findings));
  console.error("memod: fix the findings above, then commit again.");
  return 1;
}

/**
 * owns: [[memod-cli]]
 * post: `memod lint` exits 1 when there is a finding, else 0.
 * post: every `memod lint` run appends one LintEvent to the event log, with the resolutions of findings that earlier runs raised in the same files; a failure to log or send never changes the exit code.
 * post: `memod stats` prints runs, findings raised per rule, resolutions per outcome, the reused share, median run time and coverage, and exits 0.
 * post: `memod lint --only <file>...` prints and counts only findings in those files; files may be absolute or relative to the working folder.
 * post: with `--only`, the rules for changed files (untagged-export, filler-topic) also check the named files when they are unchanged.
 * post: a lint run whose files changed while it read them prints its findings but is not logged.
 * post: logged lint runs in one worktree never overlap; a run waits up to 60 s for another one, then lints without logging.
 * post: `memod hook claude` reads a PostToolUse event on stdin and prints lint findings (and, on the first edit to a file in a session, compact 1-hop `decided:`/`premise:`/`verified:` carry context) as additionalContext; it always exits 0.
 * post: `memod hook pre-commit` exits 1 when a staged source file has a finding, else 0.
 * post: both hooks add the steps to choose a topic, which name `memod topics`, when a finding is untagged-export or filler-topic, and only then; `memod lint` output never holds them.
 * post: `memod topics` prints one line per owns tag, `<topic>  <file>:<line>  <symbol>`, sorted by topic, file, then line; it exits 0 and appends no event.
 * post: a `memod.checks.json` that cannot be read is one malformed-tag finding on that file in every lint run, also with `--only`.
 * post: `memod verify <check>` runs that check's command and records the covered code when it passes; it appends no event.
 * post: `memod report` prints suggestions and always exits 0.
 * post: `memod view` prints an Archify candidate and exits 0.
 * post: `memod graph` prints the code graph as JSON and exits 0, and reads no git history; the same index gives the same bytes.
 * post: `memod graph --history` also prints each commit and the files and symbols it shaped, and exits 0; the same index and commits give the same bytes.
 * post: `memod uses <target>` prints a header line, a column line and one `<distance>  <file>` line per dependent, and exits 0; a target that is neither an indexed file nor an owned topic prints an error naming it and exits 1.
 * post: `memod uses <file>:<symbol>`, read as `memod history` reads it and when `<file>` is an indexed file (else the whole argument is a file or topic, so `node:fs` stays a package), prints a header line, a column line and one `<distance>  <file>:<symbol>` line per user, and exits 0; an unknown symbol, or a symbol in a language without symbol edges, prints an error naming it and exits 1.
 * post: `memod path <from> <to>` prints a header line and one file per line, from first to last, and exits 0; an unknown file, or no chain, prints an error naming both ends and exits 1.
 * post: an unknown command prints usage and exits 2.
 */
export async function main(argv: readonly string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (command === "lint") {
    const at = rest.indexOf("--base");
    const base = at >= 0 ? rest[at + 1] ?? "HEAD" : "HEAD";
    const onlyAt = rest.indexOf("--only");
    const only = onlyAt >= 0 ? new Set(rest.slice(onlyAt + 1).map(repoPath)) : undefined;
    const findings = await runLint(base, only);
    for (const f of findings) console.log(format(f));
    return findings.length > 0 ? 1 : 0;
  }
  if (command === "hook" && rest.length === 1 && rest[0] === "claude") return claudeHook();
  if (command === "hook" && rest.length === 1 && rest[0] === "pre-commit") return preCommitHook();
  if (command === "report") {
    const suggestions = suggestAbstractions((await buildIndex()).index, history());
    for (const s of suggestions) {
      console.log(`[${s.signals.join(", ")}]`);
      for (const sym of s.symbols) console.log(`  ${sym.file}:${sym.line}  ${sym.symbol}`);
      for (const e of s.evidence) console.log(`  evidence: ${e}`);
    }
    if (suggestions.length === 0) console.log("no suggestions");
    return 0;
  }
  if (command === "stats") {
    const s = summarize(readEvents());
    console.log(`runs: ${s.runs}`);
    console.log(`median run: ${s.medianMs === undefined ? "n/a" : `${s.medianMs} ms`}`);
    console.log(`coverage (latest whole-repo run): ${percent(s.coverage)}`);
    console.log(`duplicate-owner reused share: ${percent(s.reusedShare)}`);
    for (const [rule, n] of Object.entries(s.raised).sort()) {
      const outcomes = Object.entries(s.resolved[rule] ?? {}).sort().map(([o, k]) => `${o} ${k}`);
      console.log(`${rule}: raised ${n}${outcomes.length > 0 ? `, resolved ${outcomes.join(", ")}` : ""}`);
    }
    return 0;
  }
  if (command === "topics" && rest.length === 0) {
    const owners = (await buildIndex()).index.symbols.flatMap((s) =>
      s.tags.flatMap((t) => (t.kind === "owns" ? [{ topic: t.topic as string, file: s.file, line: s.line, symbol: s.symbol }] : [])),
    );
    owners.sort((a, b) => a.topic.localeCompare(b.topic) || a.file.localeCompare(b.file) || a.line - b.line);
    for (const o of owners) console.log(`${o.topic}  ${o.file}:${o.line}  ${o.symbol}`);
    return 0;
  }
  if (command === "verify" && rest.length === 1) return verify(rest[0]!, async () => (await buildIndex()).index);
  if (command === "history" && rest.length === 1) return historyCommand(rest[0]!);
  if (command === "view" && rest.length === 2) {
    console.log(JSON.stringify(toArchifyCandidate((await buildIndex()).index, rest[0]!, rest[1]!), null, 2));
    return 0;
  }
  if (command === "graph" && (rest.length === 0 || (rest.length === 1 && rest[0] === "--history"))) {
    const { index } = await buildIndex();
    console.log(JSON.stringify(codeGraph(index, rest.length === 1 ? await commitChanges(index) : undefined), null, 2));
    return 0;
  }
  if (command === "uses" && rest.length === 1) return usesCommand((await buildIndex()).index, rest[0]!);
  if (command === "path" && rest.length === 2) return pathCommand(codeGraph((await buildIndex()).index), rest[0]!, rest[1]!);
  console.error(USAGE);
  return 2;
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

function usesCommand(index: Index, arg: string): number {
  const graph = codeGraph(index);
  const { file, symbol } = fileAndSymbol(arg);
  if (symbol !== undefined && findTarget(graph, repoPath(file), "")?.kind === "file") return symbolUsesCommand(index, graph, repoPath(file), symbol);
  const target = findTarget(graph, repoPath(arg), arg);
  if (target === undefined) {
    console.error(`memod: no indexed file or owned topic is named ${arg}`);
    return 1;
  }
  const found = dependents(graph, target);
  const steps = "distance 1 imports it directly, distance n through n-1 other files";
  if (target.kind === "file") {
    if (found.length === 0) {
      console.log(`no indexed file imports ${target.file}, directly or through other files`);
      return 0;
    }
    console.log(`${count(found.length, "file")} ${found.length === 1 ? "imports" : "import"} ${target.file}: ${steps}`);
  } else {
    const users = found.filter((f) => f.distance > 0).length;
    console.log(`[[${target.topic}]] is owned by ${target.owners.join(", ")} (distance 0); ${count(users, "more file")} ${users === 1 ? "imports" : "import"} an owner: ${steps}`);
  }
  console.log("distance  file");
  for (const f of found) console.log(`${f.distance}  ${f.file}`);
  return 0;
}

function symbolUsesCommand(index: Index, graph: Graph, file: string, symbol: string): number {
  const name = `${file}:${symbol}`;
  const target = findSymbol(index, file, symbol);
  if (target === undefined) {
    console.error(`memod: no indexed symbol is named ${name}`);
    return 1;
  }
  if (!target.edges) {
    console.error(`memod: ${name} is in a language without symbol edges: only TypeScript, JavaScript, Rust and Swift have them; memod uses ${file} lists the files that import it`);
    return 1;
  }
  const found = symbolUsers(graph, target.id);
  if (found.length === 0) {
    console.log(`no indexed symbol uses ${name}, directly or through other symbols`);
    return 0;
  }
  console.log(`${count(found.length, "symbol")} ${found.length === 1 ? "uses" : "use"} ${name}: distance 1 uses it directly, distance n through n-1 other symbols`);
  console.log("distance  symbol");
  for (const f of found) console.log(`${f.distance}  ${f.symbol.replace("#", ":")}`);
  return 0;
}

function pathCommand(graph: Graph, fromArg: string, toArg: string): number {
  const [from, to] = [repoPath(fromArg), repoPath(toArg)];
  const missing = [from, to].filter((f) => findTarget(graph, f, "")?.kind !== "file");
  if (missing.length > 0) {
    console.error(`memod: no indexed file is named ${[...new Set(missing)].join(" or ")}`);
    return 1;
  }
  const chain = importPath(graph, from, to);
  if (chain === undefined) {
    const back = importPath(graph, to, from) === undefined ? "" : `; ${to} imports ${from}: run memod path ${to} ${from}`;
    console.error(`memod: ${from} does not import ${to}, directly or through other files${back}`);
    return 1;
  }
  console.log(`${count(chain.length - 1, "import step")} from ${from} to ${to}; each file imports the next:`);
  for (const f of chain) console.log(f);
  return 0;
}
