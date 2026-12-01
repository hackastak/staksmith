/**
 * Tests for scripts/log-decision.js (the append CLI)
 *
 * Spawns the CLI against a temp git repo and asserts on the written file,
 * exit codes, session-id resolution, and the clean no-op outside git.
 *
 * Run with: node tests/scripts/log-decision.test.js
 */

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawnSync } = require('child_process');

const CLI = path.join(__dirname, '..', '..', 'scripts', 'log-decision.js');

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

function gitRepo() {
  const dir = mkTmpDir('logdec-cli-');
  spawnSync('git', ['init'], { cwd: dir, stdio: 'pipe' });
  spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '--allow-empty', '-m', 'init'], {
    cwd: dir,
    stdio: 'pipe'
  });
  return dir;
}

function run(dir, args, env = {}) {
  return spawnSync('node', [CLI, ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, ...env }
  });
}

function sessionsDir(dir) {
  return path.join(dir, 'docs', 'audit', 'sessions');
}

console.log('log-decision CLI:');

test('logs a decision and exits 0', () => {
  const dir = gitRepo();
  try {
    const r = run(dir, ['--session', 'sx', 'chose the CLI path over a hook']);
    assert.strictEqual(r.status, 0, r.stderr);
    const f = fs.readdirSync(sessionsDir(dir)).find(n => n.endsWith('--sx.md'));
    assert.ok(f, 'record file created');
    const body = fs.readFileSync(path.join(sessionsDir(dir), f), 'utf8');
    assert.ok(body.includes('## Decisions\n\n- chose the CLI path over a hook'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('--question routes to the Questions section', () => {
  const dir = gitRepo();
  try {
    const r = run(dir, ['--session', 'sx', '--question', 'split? -> yes']);
    assert.strictEqual(r.status, 0, r.stderr);
    const body = fs.readFileSync(path.join(sessionsDir(dir), fs.readdirSync(sessionsDir(dir))[0]), 'utf8');
    assert.ok(body.includes('## Questions answered\n\n- split? -> yes'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('multiple joined args become one decision line', () => {
  const dir = gitRepo();
  try {
    run(dir, ['--session', 'sx', 'chose', 'A', 'over', 'B']);
    const body = fs.readFileSync(path.join(sessionsDir(dir), fs.readdirSync(sessionsDir(dir))[0]), 'utf8');
    assert.ok(body.includes('- chose A over B'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('STAKSMITH_SESSION_ID names the file when no --session is given', () => {
  const dir = gitRepo();
  try {
    const r = run(dir, ['a decision'], { STAKSMITH_SESSION_ID: 'envid' });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.ok(fs.readdirSync(sessionsDir(dir)).some(n => n.endsWith('--envid.md')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('no text exits 1 and writes nothing', () => {
  const dir = gitRepo();
  try {
    const r = run(dir, ['--session', 'sx']);
    assert.strictEqual(r.status, 1);
    assert.ok(!fs.existsSync(sessionsDir(dir)));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('outside a git repo it is a clean no-op (exit 0, no file)', () => {
  const dir = mkTmpDir('logdec-nongit-');
  try {
    const r = run(dir, ['a decision'], { STAKSMITH_SESSION_ID: 'x', CLAUDE_SESSION_ID: '' });
    assert.strictEqual(r.status, 0);
    assert.ok(!fs.existsSync(path.join(dir, 'docs')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

console.log(`\n  ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
