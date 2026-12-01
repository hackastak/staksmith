/**
 * Tests for scripts/lib/decision-log.js
 *
 * Covers the append-as-you-go model: text normalization, target-repo
 * resolution, parse/render round-trips, and the append path into a temp repo.
 *
 * Run with: node tests/lib/decision-log.test.js
 */

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawnSync } = require('child_process');

const dlog = require('../../scripts/lib/decision-log');

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (err) {
    console.log(`  ✗ ${name}`);
    console.log(`    Error: ${err.message}`);
    failed++;
  }
}

function mkTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function gitInit(dir) {
  spawnSync('git', ['init'], { cwd: dir, stdio: 'pipe' });
  spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '--allow-empty', '-m', 'init'], {
    cwd: dir,
    stdio: 'pipe'
  });
}

console.log('decision-log:');

// --- text + helpers ---------------------------------------------------------

test('normalizeText collapses whitespace and trims', () => {
  assert.strictEqual(dlog.normalizeText('  chose\n   X   over Y  '), 'chose X over Y');
  assert.strictEqual(dlog.normalizeText('   '), '');
  assert.strictEqual(dlog.normalizeText(undefined), '');
});

test('recordPath lands under docs/audit/sessions and sanitizes the id', () => {
  const p = dlog.recordPath('/repo', '2026-11-30', 'feature/x:1');
  assert.strictEqual(p, path.join('/repo', 'docs', 'audit', 'sessions', '2026-11-30--feature-x-1.md'));
});

test('resolveTargetRepo returns null outside a git repo', () => {
  const dir = mkTmpDir('dlog-nongit-');
  try {
    assert.strictEqual(dlog.resolveTargetRepo(dir), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('resolveBranch returns the branch inside a committed repo', () => {
  const dir = mkTmpDir('dlog-branch-');
  gitInit(dir);
  try {
    const branch = dlog.resolveBranch(dir);
    assert.ok(typeof branch === 'string' && branch.length > 0);
    assert.notStrictEqual(branch, 'HEAD');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- parse / render ---------------------------------------------------------

test('renderRecord renders bare headings for empty sections', () => {
  const md = dlog.renderRecord({ meta: { session_id: 's', start: 'a', start_commit: 'c', last_updated: 'a' } });
  assert.ok(md.includes('## Decisions\n'));
  assert.ok(md.includes('## Questions answered\n'));
  // no placeholder bullets that would reparse as entries
  assert.ok(!md.includes('- '));
});

test('parseRecord reads front-matter and bullets, ignores prose', () => {
  const md = [
    '---',
    'session_id: s1',
    'start: 2026-11-30 10:00:00',
    'start_commit: abc',
    'last_updated: 2026-11-30 10:05:00',
    '---',
    '',
    '## Decisions',
    '',
    '- chose A',
    'some prose that is not a bullet',
    '- chose B',
    '',
    '## Questions answered',
    '',
    '- q1 -> a1',
    ''
  ].join('\n');
  const rec = dlog.parseRecord(md);
  assert.strictEqual(rec.meta.session_id, 's1');
  assert.strictEqual(rec.meta.start_commit, 'abc');
  assert.deepStrictEqual(rec.decisions, ['chose A', 'chose B']);
  assert.deepStrictEqual(rec.questions, ['q1 -> a1']);
});

test('parseRecord(renderRecord(x)) round-trips', () => {
  const rec = {
    meta: { session_id: 's', start: 't0', start_commit: 'c0', last_updated: 't1' },
    decisions: ['d1', 'd2'],
    questions: ['q1 -> a1']
  };
  const rt = dlog.parseRecord(dlog.renderRecord(rec));
  assert.strictEqual(rt.meta.session_id, 's');
  assert.deepStrictEqual(rt.decisions, ['d1', 'd2']);
  assert.deepStrictEqual(rt.questions, ['q1 -> a1']);
});

// --- append path ------------------------------------------------------------

test('appendDecision rejects empty text', () => {
  const res = dlog.appendDecision({ cwd: process.cwd(), sessionId: 's', dateStr: '2026-11-30', text: '   ' });
  assert.strictEqual(res.written, false);
  assert.strictEqual(res.reason, 'empty-text');
});

test('appendDecision no-ops cleanly outside a git repo', () => {
  const dir = mkTmpDir('dlog-nongit2-');
  try {
    const res = dlog.appendDecision({ cwd: dir, sessionId: 's', dateStr: '2026-11-30', text: 'x' });
    assert.strictEqual(res.written, false);
    assert.strictEqual(res.reason, 'not-a-git-repo');
    assert.ok(!fs.existsSync(path.join(dir, 'docs')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('appendDecision creates the file with front-matter on first call', () => {
  const dir = mkTmpDir('dlog-create-');
  gitInit(dir);
  try {
    const res = dlog.appendDecision({
      cwd: dir,
      sessionId: 'sess-1',
      dateStr: '2026-11-30',
      text: '  chose   the CLI path  ',
      now: '2026-11-30 10:00:00',
      commit: 'c0ffee'
    });
    assert.strictEqual(res.written, true);
    assert.strictEqual(res.kind, 'decision');
    assert.strictEqual(res.count, 1);
    assert.ok(res.path.endsWith(path.join('docs', 'audit', 'sessions', '2026-11-30--sess-1.md')));

    const body = fs.readFileSync(res.path, 'utf8');
    assert.ok(body.includes('session_id: sess-1'));
    assert.ok(body.includes('start: 2026-11-30 10:00:00'));
    assert.ok(body.includes('start_commit: c0ffee'));
    assert.ok(body.includes('last_updated: 2026-11-30 10:00:00'));
    assert.ok(body.includes('## Decisions\n\n- chose the CLI path'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('appendDecision appends, preserves start/start_commit, updates last_updated', () => {
  const dir = mkTmpDir('dlog-append-');
  gitInit(dir);
  try {
    const common = { cwd: dir, sessionId: 'sess-2', dateStr: '2026-11-30' };
    dlog.appendDecision({ ...common, text: 'first', now: '2026-11-30 10:00:00', commit: 'aaa' });
    const res2 = dlog.appendDecision({ ...common, text: 'second', now: '2026-11-30 11:00:00', commit: 'bbb' });
    assert.strictEqual(res2.count, 2);

    const rec = dlog.parseRecord(fs.readFileSync(res2.path, 'utf8'));
    assert.deepStrictEqual(rec.decisions, ['first', 'second']);
    assert.strictEqual(rec.meta.start, '2026-11-30 10:00:00', 'start is preserved');
    assert.strictEqual(rec.meta.start_commit, 'aaa', 'start_commit is preserved');
    assert.strictEqual(rec.meta.last_updated, '2026-11-30 11:00:00', 'last_updated advances');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('appendDecision routes questions to the Questions section', () => {
  const dir = mkTmpDir('dlog-q-');
  gitInit(dir);
  try {
    const common = { cwd: dir, sessionId: 'sess-3', dateStr: '2026-11-30', commit: 'c' };
    dlog.appendDecision({ ...common, text: 'a decision', now: '2026-11-30 10:00:00' });
    dlog.appendDecision({ ...common, kind: 'question', text: 'split? -> yes', now: '2026-11-30 10:01:00' });
    const res = dlog.appendDecision({ ...common, text: 'another decision', now: '2026-11-30 10:02:00' });

    const rec = dlog.parseRecord(fs.readFileSync(res.path, 'utf8'));
    assert.deepStrictEqual(rec.decisions, ['a decision', 'another decision']);
    assert.deepStrictEqual(rec.questions, ['split? -> yes']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

console.log(`\n  ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
