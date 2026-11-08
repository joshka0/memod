import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { makeRepo, memod } from "./support.ts";

interface Candidate {
  components: { id: string; label: string; sublabel?: string }[];
  boundaries: { label: string; wraps: string[] }[];
  connections: { from: string; to: string }[];
  meta: { title: string; output: string };
}

const header = (module: string, boundary: "pure" | "io", imports: string) =>
  `/**\n * module: [[${module}]]\n * boundary: ${boundary}\n * imports: ${imports}\n */\n`;
const owner = (topic: string) => `/**\n * owns: [[${topic}]]\n */\n`;

const FILES: Record<string, string> = {
  "src/types.ts": `${header("x-types", "pure", "none")}export interface Thing { n: number }\n`,
  "src/rules.pure.ts":
    `${header("x-rules", "pure", "./util.pure.ts, ./types.ts")}import type { Thing } from "./types.ts";\n` +
    `import { helper } from "./util.pure.ts";\n\n` +
    `${owner("x-rules-score")}export function score(t: Thing) { return helper(t.n); }\n\n` +
    `${owner("x-rules-rank")}export function rank(t: Thing) { return helper(t.n); }\n`,
  "src/util.pure.ts": `${header("x-util", "pure", "none")}${owner("x-util-helper")}export function helper(n: number) { return n; }\n`,
  "src/shell.ts":
    `${header("x-shell", "io", "")}import fs from "node:fs";\nimport { score } from "./rules.pure.ts";\n\n` +
    `${owner("x-shell-run")}export function run() { return score({ n: fs.readdirSync(".").length }); }\n`,
};

function view(files: Record<string, string> = FILES): { out: string; c: Candidate } {
  const repo = makeRepo(files);
  try {
    const r = memod(repo.dir, "view", "Widget map", "widgets.json");
    assert.equal(r.status, 0, r.stderr);
    return { out: r.stdout, c: JSON.parse(r.stdout) as Candidate };
  } finally {
    repo.cleanup();
  }
}

const labelOf = (c: Candidate, id: string) => c.components.find((x) => x.id === id)?.label;
const edges = (c: Candidate) => c.connections.map((e) => `${labelOf(c, e.from)} -> ${labelOf(c, e.to)}`).sort();
const fileComponents = (c: Candidate) => c.components.filter((x) => x.sublabel !== "package");

describe("memod view", () => {
  const { c } = view();

  it("post: the candidate carries the title and output it was given", () => {
    assert.equal(c.meta.title, "Widget map");
    assert.equal(c.meta.output, "widgets.json");
  });

  it("post: one architecture component per indexed file", () => {
    assert.deepEqual(fileComponents(c).map((x) => x.label).sort(), ["rules.pure.ts", "shell.ts", "types.ts", "util.pure.ts"]);
  });

  it("post: a component is labelled with the topics its symbols own", () => {
    const rules = c.components.find((x) => x.label === "rules.pure.ts")!;
    const text = `${rules.label} ${rules.sublabel ?? ""}`;
    assert.match(text, /\[\[x-rules-score\]\]/);
    assert.match(text, /\[\[x-rules-rank\]\]/);
    const util = c.components.find((x) => x.label === "util.pure.ts")!;
    assert.doesNotMatch(`${util.sublabel}`, /x-rules/);
  });

  it("post: pure modules sit inside one 'pure units' boundary; I/O modules and packages sit outside it", () => {
    assert.equal(c.boundaries.length, 1);
    assert.match(c.boundaries[0]!.label, /pure/i);
    assert.deepEqual(c.boundaries[0]!.wraps.map((id) => labelOf(c, id)).sort(), ["rules.pure.ts", "types.ts", "util.pure.ts"]);
  });

  it("post: one connection per value import of a local file or package", () => {
    assert.deepEqual(edges(c), ["rules.pure.ts -> util.pure.ts", "shell.ts -> node:fs", "shell.ts -> rules.pure.ts"]);
  });

  it("post: type-only imports draw no edge", () => {
    assert.ok(!edges(c).some((e) => e.endsWith("-> types.ts")), edges(c).join("\n"));
  });

  it("post: every connection joins two components in the candidate", () => {
    const ids = new Set(c.components.map((x) => x.id));
    for (const e of c.connections) assert.ok(ids.has(e.from) && ids.has(e.to), JSON.stringify(e));
  });

  it("post: a package imported by two files is one component with one edge from each", () => {
    const { c: two } = view({
      "src/a.ts": `${header("x-a", "io", "")}import fs from "node:fs";\n${owner("x-a-one")}export function a() { return fs; }\n`,
      "src/b.ts": `${header("x-b", "io", "")}import fs from "node:fs";\n${owner("x-b-one")}export function b() { return fs; }\n`,
    });
    assert.equal(two.components.filter((x) => x.label === "node:fs").length, 1);
    assert.deepEqual(edges(two), ["a.ts -> node:fs", "b.ts -> node:fs"]);
  });

  it("post: the same Index yields identical JSON regardless of the order files were created", () => {
    const first = view(FILES).out;
    const reversed = view(Object.fromEntries(Object.entries(FILES).reverse())).out;
    assert.equal(reversed, first);
    assert.equal(view(FILES).out, first);
  });
});
