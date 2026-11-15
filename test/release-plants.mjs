/**
 * Audit: R1 dirty, R5 outside main, H3 repeat, H2 parent, H5 scripts/devDeps,
 * H5 branch memodSource, H5 extra path, R12 stale dist, R8 failed publication,
 * R15 cleanup -> named contract tests. R1–R15/H1–H10 otherwise live in release.test.ts.
 * Release-id memodSource is tested as a previous release id (a valid release id
 * cannot be embedded in its own content-addressed tree without a hash fixed point).
 * No consumer plants; network cases live in release-install/run.mjs.
 * Run: node test/release-plants.mjs. Only copies of the command are changed.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT, ENV, run } from './release-support.mjs';
const original = fs.readFileSync(path.join(ROOT, 'scripts/release.mjs'), 'utf8');
const plants = [
  { name: 'dirty-tree-accepted', test: 'R1', before: "if (git('status', '--porcelain=v1', '--untracked-files=all'))", after: "if (false && git('status', '--porcelain=v1', '--untracked-files=all'))" },
  { name: 'outside-main-accepted', test: 'R5', before: "execFileSync('git', ['merge-base', '--is-ancestor', source, 'refs/heads/main']);", after: '' },
  { name: 'repeat-makes-commit', test: 'H3', before: 'if (manifest.memodSource === source)', after: 'if (false && manifest.memodSource === source)' },
  { name: 'previous-release-not-parent', test: 'H2', before: "const parents = previous ? ['-p', previous] : [];", after: 'const parents = [];' },
  { name: 'scripts-remain', test: 'H5', before: 'delete manifest.scripts;', after: '' },
  { name: 'devDependencies-remain', test: 'H5', before: 'delete manifest.devDependencies;', after: '' },
  { name: 'source-is-branch', test: 'H5', before: 'manifest.memodSource = source;', after: "manifest.memodSource = 'main';" },
  { name: 'source-is-release-id', test: 'H2', before: 'manifest.memodSource = source;', after: 'manifest.memodSource = previous ?? source;' },
  { name: 'outside-packed-set', test: 'H5', before: "stage('add', '--all', '--force', '--', '.');", after: "writeFileSync(join(packed, 'unexpected.txt'), 'outside packed set');\n  stage('add', '--all', '--force', '--', '.');" },
  { name: 'stale-local-dist', test: 'R12', before: "const packed = join(scratch, 'package');", after: "const packed = join(scratch, 'package');\n  try { writeFileSync(join(packed, 'dist/stale-secret.js'), readFileSync(join(root, 'dist/stale-secret.js'))); } catch {}" },
  { name: 'ref-moves-on-build-failure', test: 'R8', before: "run('pnpm', ['pack', '--out', join(scratch, 'package.tgz')], build);", after: "try { run('pnpm', ['pack', '--out', join(scratch, 'package.tgz')], build); } catch (e) { git('update-ref', 'refs/heads/release', source); throw e; }" },
  { name: 'scratch-left-behind', test: 'R15', before: 'if (scratch) rmSync(scratch, { recursive: true });', after: '' },
];
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'memod-release-plants-'));
const evidence = [];
try {
  for (const p of plants) {
    assert.equal(original.split(p.before).length, 2, 'unique mutation site: ' + p.name);
    const script = path.join(scratch, p.name + '.mjs');
    const execute = env => run(ROOT, process.execPath, ['--test', '--test-reporter=tap', '--test-name-pattern=^' + p.test + ' ', 'test/release.test.ts'], { env: { ...ENV, ...env }, maxBuffer: 16 * 1024 * 1024 });
    const baseline = execute({}); assert.equal(baseline.status, 0, p.name + ' baseline: ' + baseline.stdout + baseline.stderr); assert.match(baseline.stdout, /# pass 1\n/);
    fs.writeFileSync(script, original.replace(p.before, p.after));
    const planted = execute({ MEMOD_RELEASE_SCRIPT: script });
    assert.equal(planted.status, 1, 'escaped plant ' + p.name + ': ' + planted.stdout + planted.stderr); assert.match(planted.stdout, /ERR_ASSERTION/); assert.doesNotMatch(planted.stdout + planted.stderr, /SyntaxError|ERR_MODULE_NOT_FOUND/);
    const first = planted.stdout.match(/error: ([\s\S]*?)\n\s+code: 'ERR_ASSERTION'/)?.[1]?.trim(); assert.ok(first, 'first failing assertion captured');
    const restored = execute({}); assert.equal(restored.status, 0, p.name + ' restored');
    evidence.push({ plant: p.name, test: p.test, baseline: baseline.status, planted: planted.status, restored: restored.status, firstFailingAssertion: first, tap: planted.stdout + planted.stderr });
    fs.writeFileSync(path.join(ROOT, 'test/release-install/plants.json'), JSON.stringify(evidence, null, 2) + '\n');
    console.log(`${p.name}: ${p.test}; baseline=0 planted=1 restored=0; ${first.split('\n').filter(x => x.trim() && !x.trim().startsWith('|'))[0]}`);
  }
} finally { fs.rmSync(scratch, { recursive: true, force: true }); }
console.log(`Caught ${evidence.length}/${plants.length} plants`);
