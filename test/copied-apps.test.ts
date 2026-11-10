import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { copyFolders, inCopy } from "../src/copies.pure.ts";
import { findings, git, makeRepo, memod, write } from "./support.ts";

const TAGGED = "/**\n * owns: [[demo-site-page-render]]\n */\nexport function renderPage() {}\n";
const UNTAGGED = "export function renderPage() {}\n";
const pkg = (memodField?: unknown) => JSON.stringify({ name: "site", memod: memodField });
const COPY_OF_DEMO = pkg({ copyOf: "sites/demo" });

/** The original app `sites/demo`, committed, with its tagged export. */
const ORIGINAL = { "sites/demo/package.json": pkg(), "sites/demo/src/page.ts": TAGGED };

function inFiles(dir: string, rule: string, folder: string) {
  const r = memod(dir, "lint");
  return { r, hits: findings(r.stdout).filter((f) => f.rule === rule && f.file.startsWith(`${folder}/`)) };
}

describe("copied apps (docs/copied-apps-failures.md)", () => {
  it("C1: an untagged export in a copied app gives no untagged-export when the file is changed or staged", () => {
    const repo = makeRepo({ ...ORIGINAL, "sites/bakery/package.json": COPY_OF_DEMO, "sites/bakery/src/page.ts": TAGGED });
    try {
      write(repo.dir, { "sites/bakery/src/page.ts": UNTAGGED });
      assert.deepEqual(inFiles(repo.dir, "untagged-export", "sites/bakery").hits, [], "changed");
      assert.equal(memod(repo.dir, "lint").status, 0);
      git(repo.dir, "add", "-A");
      assert.deepEqual(inFiles(repo.dir, "untagged-export", "sites/bakery").hits, [], "staged");
      assert.equal(memod(repo.dir, "hook", "pre-commit").status, 0);
    } finally {
      repo.cleanup();
    }
  });

  it("C1: the same untagged export is still reported when the folder has no copyOf", () => {
    const repo = makeRepo({ ...ORIGINAL, "sites/bakery/package.json": pkg(), "sites/bakery/src/page.ts": TAGGED });
    try {
      write(repo.dir, { "sites/bakery/src/page.ts": UNTAGGED });
      const { r, hits } = inFiles(repo.dir, "untagged-export", "sites/bakery");
      assert.equal(hits.length, 1, r.stdout);
      assert.equal(r.status, 1);
    } finally {
      repo.cleanup();
    }
  });

  it("C2: a copy that owns the same topic as its original gives no duplicate-owner", () => {
    const repo = makeRepo({ ...ORIGINAL, "sites/bakery/package.json": COPY_OF_DEMO, "sites/bakery/src/page.ts": TAGGED });
    try {
      const r = memod(repo.dir, "lint");
      assert.equal(r.status, 0, r.stdout);
      assert.doesNotMatch(r.stdout, /duplicate-owner/);
    } finally {
      repo.cleanup();
    }
  });

  it("C2: the same two owners of one topic give duplicate-owner when the folder has no copyOf", () => {
    const repo = makeRepo({ ...ORIGINAL, "sites/bakery/package.json": pkg(), "sites/bakery/src/page.ts": TAGGED });
    try {
      const r = memod(repo.dir, "lint");
      assert.equal(r.status, 1);
      assert.match(r.stdout, /duplicate-owner/);
    } finally {
      repo.cleanup();
    }
  });

  it("C3: the original stays checked: an untagged export in it still gives untagged-export when changed", () => {
    const repo = makeRepo({ ...ORIGINAL, "sites/bakery/package.json": COPY_OF_DEMO, "sites/bakery/src/page.ts": TAGGED });
    try {
      write(repo.dir, { "sites/demo/src/page.ts": `${TAGGED}export function renderFooter() {}\n` });
      const { r, hits } = inFiles(repo.dir, "untagged-export", "sites/demo");
      assert.equal(hits.length, 1, r.stdout);
      assert.equal(r.status, 1);
    } finally {
      repo.cleanup();
    }
  });

  it("C4: a folder whose name starts with the copy name (sites/bakery2) is not left out", () => {
    const repo = makeRepo({
      ...ORIGINAL,
      "sites/bakery/package.json": COPY_OF_DEMO,
      "sites/bakery/src/page.ts": TAGGED,
      "sites/bakery2/package.json": pkg(),
      "sites/bakery2/src/page.ts": TAGGED,
    });
    try {
      write(repo.dir, { "sites/bakery2/src/page.ts": UNTAGGED });
      const { r, hits } = inFiles(repo.dir, "untagged-export", "sites/bakery2");
      assert.equal(hits.length, 1, r.stdout);
    } finally {
      repo.cleanup();
    }
  });

  it("C4: inCopy matches the copy folder and what is inside it, not a sibling that shares the name prefix", () => {
    const folders = ["sites/bakery"];
    assert.equal(inCopy("sites/bakery/src/page.ts", folders), true);
    assert.equal(inCopy("sites/bakery2/src/page.ts", folders), false);
    assert.equal(inCopy("sites/bake/src/page.ts", folders), false);
    assert.equal(inCopy("sites/demo/src/page.ts", folders), false);
  });

  const at = (text: string) => [{ path: "sites/bakery/package.json", text }];
  const NOT_COPIES: [string, string][] = [
    ["not valid JSON", "{ \"name\": \"site\", "],
    ["empty file", ""],
    ["no memod field", JSON.stringify({ name: "site" })],
    ["memod without copyOf", pkg({ other: 1 })],
    ["empty copyOf", pkg({ copyOf: "" })],
    ["number copyOf", pkg({ copyOf: 7 })],
    ["array copyOf", pkg({ copyOf: ["sites/demo"] })],
    ["null copyOf", pkg({ copyOf: null })],
    ["memod that is a string", pkg("sites/demo")],
    ["copyOf that names its own folder", pkg({ copyOf: "sites/bakery" })],
  ];
  for (const [label, text] of NOT_COPIES)
    it(`C5: a package.json that is ${label} does not make a copy`, () => {
      assert.deepEqual(copyFolders(at(text)), []);
    });

  it("C5: a valid copyOf makes the package.json folder a copy", () => {
    assert.deepEqual(copyFolders(at(COPY_OF_DEMO)), ["sites/bakery"]);
  });

  it("C5: a package.json with copyOf naming its own folder does not hide untagged exports", () => {
    const repo = makeRepo({ "sites/bakery/package.json": pkg({ copyOf: "sites/bakery" }), "sites/bakery/src/page.ts": TAGGED });
    try {
      write(repo.dir, { "sites/bakery/src/page.ts": UNTAGGED });
      const { r, hits } = inFiles(repo.dir, "untagged-export", "sites/bakery");
      assert.equal(hits.length, 1, r.stdout);
    } finally {
      repo.cleanup();
    }
  });

  it("C5: an invalid package.json does not stop lint, and its folder is still checked", () => {
    const repo = makeRepo({ "sites/bakery/package.json": "{ not json", "sites/bakery/src/page.ts": TAGGED });
    try {
      write(repo.dir, { "sites/bakery/src/page.ts": UNTAGGED });
      const { r, hits } = inFiles(repo.dir, "untagged-export", "sites/bakery");
      assert.equal(hits.length, 1, `${r.stdout}${r.stderr}`);
    } finally {
      repo.cleanup();
    }
  });

  it("C6: files in subfolders of a copied app are left out too", () => {
    const deep = "sites/bakery/src/components/cart/line-item.ts";
    const repo = makeRepo({ ...ORIGINAL, "sites/bakery/package.json": COPY_OF_DEMO, "sites/bakery/src/page.ts": TAGGED, [deep]: TAGGED });
    try {
      write(repo.dir, { [deep]: UNTAGGED, "sites/bakery/src/components/header.ts": `${TAGGED}export function renderHeader() {}\n` });
      git(repo.dir, "add", "-A");
      const r = memod(repo.dir, "lint");
      assert.equal(r.status, 0, r.stdout);
      assert.doesNotMatch(r.stdout, /untagged-export|duplicate-owner/);
      assert.equal(memod(repo.dir, "hook", "pre-commit").status, 0);
    } finally {
      repo.cleanup();
    }
  });

  it("C7: the pre-commit hook passes when the staged files are only a new copied app", () => {
    const repo = makeRepo(ORIGINAL);
    try {
      write(repo.dir, {
        "sites/bakery/package.json": COPY_OF_DEMO,
        "sites/bakery/src/page.ts": TAGGED,
        "sites/bakery/src/menu/list.ts": UNTAGGED.replace("renderPage", "renderMenu"),
      });
      git(repo.dir, "add", "-A");
      const r = memod(repo.dir, "hook", "pre-commit");
      assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    } finally {
      repo.cleanup();
    }
  });

  it("C7: the pre-commit hook blocks the same new folder when its package.json has no copyOf", () => {
    const repo = makeRepo(ORIGINAL);
    try {
      write(repo.dir, { "sites/bakery/package.json": pkg(), "sites/bakery/src/page.ts": TAGGED });
      git(repo.dir, "add", "-A");
      const r = memod(repo.dir, "hook", "pre-commit");
      assert.notEqual(r.status, 0);
      assert.match(`${r.stdout}${r.stderr}`, /duplicate-owner/);
    } finally {
      repo.cleanup();
    }
  });

  it("C8: an untracked copied app (not yet added) is left out as well", () => {
    const repo = makeRepo(ORIGINAL);
    try {
      write(repo.dir, { "sites/bakery/package.json": COPY_OF_DEMO, "sites/bakery/src/page.ts": TAGGED });
      assert.match(git(repo.dir, "status", "--porcelain"), /\?\? sites\/bakery\//);
      const r = memod(repo.dir, "lint");
      assert.equal(r.status, 0, r.stdout);
      assert.doesNotMatch(r.stdout, /duplicate-owner|untagged-export/);
    } finally {
      repo.cleanup();
    }
  });

  it("C8: an untracked folder without copyOf is still checked (the case C8 relies on)", () => {
    const repo = makeRepo(ORIGINAL);
    try {
      write(repo.dir, { "sites/bakery/package.json": pkg(), "sites/bakery/src/page.ts": TAGGED });
      const r = memod(repo.dir, "lint");
      assert.equal(r.status, 1, r.stdout);
      assert.match(r.stdout, /duplicate-owner/);
    } finally {
      repo.cleanup();
    }
  });
});
