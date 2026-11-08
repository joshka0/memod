import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { makeRepo, memod } from "./support.ts";

const CLEAN = { "src/a.ts": "/**\n * owns: [[x-cli-clean]]\n */\nexport function a() {}\n" };
const BROKEN = { "src/a.ts": "export function (\n" };

describe("memod cli", () => {
  it("post: `memod lint` exits 1 when there is a finding", () => {
    const repo = makeRepo(BROKEN);
    try {
      const r = memod(repo.dir, "lint");
      assert.equal(r.status, 1);
      assert.match(r.stdout, /parse-error/);
    } finally {
      repo.cleanup();
    }
  });

  it("post: `memod lint` exits 0 and prints no finding when there is none", () => {
    const repo = makeRepo(CLEAN);
    try {
      const r = memod(repo.dir, "lint");
      assert.equal(r.status, 0);
      assert.doesNotMatch(r.stdout, /parse-error|malformed-tag|duplicate-owner|untagged-export|boundary-violation|stale-premise/);
    } finally {
      repo.cleanup();
    }
  });

  it("post: `memod report` prints suggestions and always exits 0, even when lint would fail", () => {
    const repo = makeRepo(BROKEN);
    try {
      assert.equal(memod(repo.dir, "lint").status, 1);
      assert.equal(memod(repo.dir, "report").status, 0);
    } finally {
      repo.cleanup();
    }
  });

  it("post: `memod view` prints an Archify candidate as JSON and exits 0", () => {
    const repo = makeRepo(CLEAN);
    try {
      const r = memod(repo.dir, "view", "Clean", "clean.json");
      assert.equal(r.status, 0);
      const c = JSON.parse(r.stdout);
      assert.equal(c.diagram_type, "architecture");
      assert.equal(c.meta.title, "Clean");
    } finally {
      repo.cleanup();
    }
  });

  it("post: an unknown command prints usage and exits 2", () => {
    const repo = makeRepo(CLEAN);
    try {
      const r = memod(repo.dir, "frobnicate");
      assert.equal(r.status, 2);
      const text = `${r.stdout}${r.stderr}`;
      assert.match(text, /usage/i);
      for (const command of ["lint", "report", "view"]) assert.match(text, new RegExp(command));
    } finally {
      repo.cleanup();
    }
  });
});
