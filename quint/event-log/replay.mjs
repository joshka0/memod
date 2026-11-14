// Replays event_log.qnt traces through memod's real extractRecords, lint,
// previousFindings, resolveFindings and summarize, and compares the counts after every step.
// The log is kept as JSON lines and parsed on every read, as cli.ts readEvents() and record() do.
// MEMOD_SRC points at the src/ folder to load (a planted copy in plants.sh).
import { run, stateCheck } from "@firfi/quint-connect";
import { resolve } from "node:path";

const src = resolve(process.env.MEMOD_SRC ?? "../../src");
const { extractRecords } = await import(`${src}/extract.pure.ts`);
const { lint } = await import(`${src}/lint.pure.ts`);
const { carriedFindings, previousFindings, resolveFindings, summarize } = await import(`${src}/stats.pure.ts`);

// Accept any pick value as is (a minimal Standard Schema).
const any = { "~standard": { version: 1, vendor: "memod", validate: (value) => ({ value }) } };

const OWNER = `/**\n * owns: [[x-slug-make]]\n */\nexport function slug(s: string) { return s.toLowerCase(); }\n`;
const COPY = `/**\n * owns: [[x-slug-make]]\n */\nexport function slugify(s: string) { return s.toLowerCase(); }\n`;
const CALLER = `import { slug } from "./a.ts";\n/**\n * owns: [[x-slug-make]]\n */\nexport function slugify(s: string) { return slug(s); }\n`;

// b: "copy" (F present), "caller" (fixed by reuse) or "gone" (fixed by deleting b.ts).
function indexOf(b) {
  const parts = [extractRecords("a.ts", OWNER), ...(b === "gone" ? [] : [extractRecords("b.ts", b === "copy" ? COPY : CALLER)])];
  return { files: parts.map((p) => p.file), symbols: parts.flatMap((p) => p.symbols), problems: parts.flatMap((p) => p.problems) };
}

const worktree = (r) => (r === "B1" ? "B" : "A");

function driver() {
  const code = { A: "copy", B: "copy" };
  const lines = []; // events.jsonl
  // As cli.ts readEvents(): skip a torn line from an interrupted write.
  const readEvents = () => lines.flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
  const pending = {};
  let fixes = 0n;
  const resolved = () => BigInt(Object.values(summarize(readEvents()).resolved["duplicate-owner"] ?? {}).reduce((a, b) => a + b, 0));
  return {
    actions: {
      init: { picks: {}, handler: () => {} },
      step: { picks: {}, handler: () => {} },
      // The model has one Fix; the replay takes turns: an odd fix deletes b.ts, an even fix makes it call the owner.
      Fix: { picks: { w: any }, handler: ({ w }) => { fixes += 1n; code[w] = fixes % 2n === 1n ? "gone" : "caller"; } },
      Break: { picks: { w: any }, handler: ({ w }) => { code[w] = "copy"; } },
      ReadCode: {
        picks: { r: any },
        handler: ({ r }) => {
          const index = indexOf(code[worktree(r)]);
          const findings = lint({ checks: {}, adrNumbers: new Set(), index, changedPremises: new Set(), changedFiles: new Set() }).filter((f) => f.file === "b.ts");
          pending[r] = { index, findings };
        },
      },
      ReadLog: {
        picks: { r: any },
        handler: ({ r }) => {
          pending[r].previous = previousFindings(readEvents(), pending[r].index.files.map((f) => f.file), worktree(r), true);
        },
      },
      Append: {
        picks: { r: any },
        handler: ({ r }) => {
          const { index, findings, previous } = pending[r];
          const res = resolveFindings(previous, findings, index);
          lines.push(JSON.stringify({ at: "", memodVersion: "replay", worktree: worktree(r), scope: index.files.map((f) => f.file), wholeRepo: true, durationMs: 0, findings, carried: carriedFindings(previous, findings, index), resolved: res, exports: 1, tagged: 1 }));
          delete pending[r];
        },
      },
    },
    getState: () => ({ resolved: resolved(), fixes, logLength: BigInt(lines.length) }),
  };
}

const field = (raw, name) => {
  const key = Object.keys(raw).find((k) => k === name || k.endsWith(`::${name}`) || k.endsWith(`_${name}`));
  return raw[key];
};

try {
  const result = await run({
    spec: resolve("event_log.qnt"),
    quintBin: resolve("node_modules/.bin/quint"),
    main: "shared",
    ...(process.env.TEST
      ? { generation: { mode: "test", test: process.env.TEST } }
      : { init: "init", step: "step", nTraces: Number(process.env.TRACES ?? 2000), maxSteps: 14 }),
    seed: process.env.SEED ?? "42",
    driver,
    stateCheck: stateCheck(
      (raw) => ({ resolved: field(raw, "resolved"), fixes: field(raw, "fixes"), logLength: BigInt(field(raw, "log").length) }),
      (spec, impl) => {
        const ok = spec.resolved === impl.resolved && spec.fixes === impl.fixes && spec.logLength === impl.logLength;
        if (!ok) console.error(`mismatch spec=${JSON.stringify(spec, (_, v) => (typeof v === "bigint" ? String(v) : v))} impl=${JSON.stringify(impl, (_, v) => (typeof v === "bigint" ? String(v) : v))}`);
        return ok;
      },
    ),
  });
  console.log(`replay ok: ${result.tracesReplayed} traces agree with the model`);
  // Fixed findings must stay fixed: a reproduced F2, F3 or F6 fails the replay.
  // F1 (overlapping runs) is fixed by withLintLock in cli.ts, which is I/O: the model's LOCKED guard covers it, not this replay.
  const regressed = [];
  const lintRun = (r) => [["ReadCode", r], ["ReadLog", r], ["Append", r]];
  // F3 at 0f67695 (event_log.qnt worktreesTest): B's unfixed run between A's runs.
  {
    const d = driver();
    for (const [action, arg] of [...lintRun("A1"), ["Fix", "A"], ...lintRun("A1"), ...lintRun("B1"), ...lintRun("A1")])
      d.actions[action].handler(action === "Fix" ? { w: arg } : { r: arg });
    const { resolved, fixes } = d.getState();
    if (resolved > fixes) regressed.push("F3");
    console.log(`F3 ${resolved > fixes ? "reproduced" : "absent"} in real code: resolved ${resolved}, fixes ${fixes}`);
  }
  // F2 (outside the model, no concurrency): b.ts repeats its owns tag, then one fix makes it reuse a.ts.
  const twice = (text) => text.replace(" * owns: [[x-slug-make]]\n", " * owns: [[x-slug-make]]\n * owns: [[x-slug-make]]\n");
  const indexWith = (b) => {
    const parts = [extractRecords("a.ts", OWNER), extractRecords("b.ts", b)];
    return { files: parts.map((p) => p.file), symbols: parts.flatMap((p) => p.symbols), problems: parts.flatMap((p) => p.problems) };
  };
  const events = [];
  for (const b of [twice(COPY), twice(CALLER)]) {
    const index = indexWith(b);
    const findings = lint({ checks: {}, adrNumbers: new Set(), index, changedPremises: new Set(), changedFiles: new Set() }).filter((f) => f.file === "b.ts");
    events.push(JSON.parse(JSON.stringify({ at: "", memodVersion: "replay", worktree: "A", scope: ["b.ts"], wholeRepo: false, durationMs: 0, findings, resolved: resolveFindings(previousFindings(events, ["b.ts"], "A", false), findings, index), exports: 1, tagged: 1 })));
  }
  const st = summarize(events);
  const n = Object.values(st.resolved["duplicate-owner"] ?? {}).reduce((a, b) => a + b, 0);
  if (n > 1) regressed.push("F2");
  console.log(`F2 ${n > 1 ? "reproduced" : "absent"} in real code: raised ${st.raised["duplicate-owner"] ?? 0}, resolved ${n}, fixes 1`);
  // F6 (outside the model, no concurrency): committed b.ts with an untagged export and no edits.
  // `--only b.ts` applies untagged-export; a whole-repo run skips it on a file equal to the base.
  {
    const plain = [extractRecords("b.ts", `export function plain() { return 1; }\n`)];
    const index = { files: plain.map((p) => p.file), symbols: plain.flatMap((p) => p.symbols), problems: plain.flatMap((p) => p.problems) };
    const log = [];
    for (const only of [true, false, true, false]) {
      const findings = lint({ checks: {}, adrNumbers: new Set(), index, changedPremises: new Set(), changedFiles: new Set(only ? ["b.ts"] : []) });
      const previous = previousFindings(log, ["b.ts"], "A", !only);
      log.push(JSON.parse(JSON.stringify({ at: "", memodVersion: "replay", worktree: "A", scope: ["b.ts"], wholeRepo: !only, durationMs: 0, findings, carried: carriedFindings(previous, findings, index), resolved: resolveFindings(previous, findings, index), exports: 1, tagged: 0 })));
    }
    const f6 = summarize(log);
    const k = Object.values(f6.resolved["untagged-export"] ?? {}).reduce((a, b) => a + b, 0);
    if (f6.raised["untagged-export"] !== 1 || k > 0) regressed.push("F6");
    console.log(`F6 ${k > 0 ? "reproduced" : "absent"} in real code: raised ${f6.raised["untagged-export"] ?? 0}, resolved ${k}, fixes 0`);
  }
  if (regressed.length > 0) {
    console.error(`replay FAILED: fixed findings came back: ${regressed.join(" ")}`);
    process.exitCode = 1;
  }
} catch (e) {
  console.error(`replay FAILED: ${e.name}: ${e.message}`);
  process.exitCode = 1;
}
