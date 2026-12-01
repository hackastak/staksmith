/**
 * Tests for scripts/lib/decision-log.js
 *
 * Covers marker extraction (the agent-authored content source), target-repo
 * resolution, record rendering, and the full write path into a temp git repo.
 *
 * Run with: node tests/lib/decision-log.test.js
 */

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawnSync } = require('child_process');

const dlog = require('../../scripts/lib/decision-log');

// Test helper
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
}

// Build a Claude Code JSONL transcript from simple entries
function jsonl(entries) {
  return entries.map(e => JSON.stringify(e)).join('\n') + '\n';
}

console.log('decision-log:');

// --- marker scanning --------------------------------------------------------

test('scanMarkers extracts decisions and answered questions', () => {
  const text =
    'prose <!-- decision: chose A over B --> more\n' +
    '<!-- answered: should we split? -> yes, 6 tasks -->';
  const { decisions, questions } = dlog.scanMarkers(text);
  assert.deepStrictEqual(decisions, ['chose A over B']);
  assert.deepStrictEqual(questions, ['should we split? -> yes, 6 tasks']);
});

test('matchMarkers collapses inner whitespace and drops empty markers', () => {
  const text = '<!-- decision:   chose\n   X   over   Y   --> <!-- decision:   -->';
  const got = dlog.matchMarkers(text, dlog.DECISION_RE);
  assert.deepStrictEqual(got, ['chose X over Y']);
});

test('matchMarkers is case-insensitive and does not mutate shared regex state', () => {
  const text = '<!-- DECISION: first --> <!-- decision: second -->';
  // Run twice to confirm lastIndex is not carried across calls
  assert.deepStrictEqual(dlog.matchMarkers(text, dlog.DECISION_RE), ['first', 'second']);
  assert.deepStrictEqual(dlog.matchMarkers(text, dlog.DECISION_RE), ['first', 'second']);
});

test('scanMarkers returns empty arrays for text with no markers', () => {
  const { decisions, questions } = dlog.scanMarkers('just prose, no markers here');
  assert.deepStrictEqual(decisions, []);
  assert.deepStrictEqual(questions, []);
});

// --- transcript extraction --------------------------------------------------

test('collectAssistantText ignores user messages and tool_use blocks', () => {
  const transcript = jsonl([
    { type: 'user', message: { role: 'user', content: 'ignore me <!-- decision: user marker -->' } },
    {
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [
          { type: 'text', text: 'real <!-- decision: agent marker -->' },
          { type: 'tool_use', name: 'Edit', input: { file_path: '/x' } }
        ]
      }
    }
  ]);
  const text = dlog.collectAssistantText(transcript);
  assert.ok(text.includes('agent marker'));
  assert.ok(!text.includes('user marker'));
});

test('extractFromTranscript only honors markers the assistant authored', () => {
  const transcript = jsonl([
    { type: 'user', message: { role: 'user', content: '<!-- decision: from the user -->' } },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: '<!-- decision: from the agent -->' }] } }
  ]);
  const { decisions } = dlog.extractFromTranscript(transcript);
  assert.deepStrictEqual(decisions, ['from the agent']);
});

test('extractFromTranscript tolerates malformed JSONL lines', () => {
  const transcript =
    'not json\n' +
    JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: '<!-- decision: survived -->' }] } }) +
    '\n{ broken\n';
  const { decisions } = dlog.extractFromTranscript(transcript);
  assert.deepStrictEqual(decisions, ['survived']);
});

// --- record rendering -------------------------------------------------------

test('buildDecisionRecord renders front-matter and both sections', () => {
  const md = dlog.buildDecisionRecord({
    sessionId: 'abc123',
    start: '2026-11-30 10:00:00',
    end: '2026-11-30 10:30:00',
    commit: 'deadbeef',
    decisions: ['chose markers over LLM summary'],
    questions: ['break it down? -> yes']
  });
  assert.ok(md.startsWith('---\n'));
  assert.ok(md.includes('session_id: abc123'));
  assert.ok(md.includes('start: 2026-11-30 10:00:00'));
  assert.ok(md.includes('end: 2026-11-30 10:30:00'));
  assert.ok(md.includes('commit: deadbeef'));
  assert.ok(md.includes('## Decisions\n- chose markers over LLM summary'));
  assert.ok(md.includes('## Questions answered\n- break it down? -> yes'));
  // Must NOT carry a tool/action transcript or files-changed section
  assert.ok(!/files? changed/i.test(md));
  assert.ok(!/tools? used/i.test(md));
});

test('buildDecisionRecord uses "unknown" for a missing commit', () => {
  const md = dlog.buildDecisionRecord({ sessionId: 's', start: 'a', end: 'b', commit: null, decisions: ['d'], questions: [] });
  assert.ok(md.includes('commit: unknown'));
});

test('recordPath lands under docs/audit/sessions and sanitizes the id', () => {
  const p = dlog.recordPath('/repo', '2026-11-30', 'weird/id:1');
  assert.strictEqual(p, path.join('/repo', 'docs', 'audit', 'sessions', '2026-11-30--weird-id-1.md'));
});

// --- write path -------------------------------------------------------------

test('resolveTargetRepo returns null outside a git repo', () => {
  const dir = mkTmpDir('dlog-nongit-');
  try {
    assert.strictEqual(dlog.resolveTargetRepo(dir), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('writeDecisionRecord no-ops cleanly outside a git repo', () => {
  const dir = mkTmpDir('dlog-nongit2-');
  try {
    const res = dlog.writeDecisionRecord({
      cwd: dir,
      sessionId: 's1',
      start: 'a',
      end: 'b',
      dateStr: '2026-11-30',
      transcriptContent: jsonl([{ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: '<!-- decision: x -->' }] } }])
    });
    assert.strictEqual(res.written, false);
    assert.strictEqual(res.reason, 'not-a-git-repo');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('writeDecisionRecord skips a session with no markers', () => {
  const dir = mkTmpDir('dlog-nomark-');
  gitInit(dir);
  try {
    const res = dlog.writeDecisionRecord({
      cwd: dir,
      sessionId: 's2',
      start: 'a',
      end: 'b',
      dateStr: '2026-11-30',
      transcriptContent: jsonl([{ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'no markers here' }] } }])
    });
    assert.strictEqual(res.written, false);
    assert.strictEqual(res.reason, 'no-markers');
    assert.ok(!fs.existsSync(path.join(dir, 'docs', 'audit', 'sessions')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('writeDecisionRecord writes the expected file and sections in a git repo', () => {
  const dir = mkTmpDir('dlog-write-');
  gitInit(dir);
  try {
    const transcript = jsonl([
      { type: 'user', message: { role: 'user', content: 'do the thing' } },
      {
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [
            { type: 'text', text: 'working <!-- decision: chose markers over LLM -->' },
            { type: 'tool_use', name: 'Write', input: { file_path: '/x' } },
            { type: 'text', text: '<!-- answered: break down? -> yes, 6 tasks -->' }
          ]
        }
      }
    ]);
    const res = dlog.writeDecisionRecord({
      cwd: dir,
      sessionId: 'sess-xyz',
      start: '2026-11-30 10:00:00',
      end: '2026-11-30 10:30:00',
      dateStr: '2026-11-30',
      transcriptContent: transcript
    });
    assert.strictEqual(res.written, true);
    assert.strictEqual(res.decisions, 1);
    assert.strictEqual(res.questions, 1);
    assert.ok(fs.existsSync(res.path));
    assert.ok(res.path.endsWith(path.join('docs', 'audit', 'sessions', '2026-11-30--sess-xyz.md')));

    const body = fs.readFileSync(res.path, 'utf8');
    assert.ok(body.includes('session_id: sess-xyz'));
    assert.ok(body.includes('## Decisions\n- chose markers over LLM'));
    assert.ok(body.includes('## Questions answered\n- break down? -> yes, 6 tasks'));
    // The excluded content must not leak in
    assert.ok(!body.includes('/x'));
    assert.ok(!body.toLowerCase().includes('tool_use'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// A dashboard-driven `claude -p` run reaches the same Stop hook with the same
// transcript shape, so extraction is identical regardless of session origin.
test('markers extract identically for a claude -p style transcript', () => {
  const transcript = jsonl([
    { role: 'assistant', content: '<!-- decision: headless run decision -->' }
  ]);
  const { decisions } = dlog.extractFromTranscript(transcript);
  assert.deepStrictEqual(decisions, ['headless run decision']);
});

console.log(`\n  ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
