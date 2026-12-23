/**
 * Tests for the commit scan: real `git commit` runs in throwaway repos, with the
 * hook put there by the real installer.
 *
 * A stand-in for gitleaks reports lines containing FAKE_SECRET, so these run
 * where gitleaks is not installed. The last tests use the real one if it is.
 * Private values are put together at run time, so this file passes its own scan.
 *
 * Run with: node tests/commit-scan/commit-scan.test.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

if (process.platform === 'win32') {
  console.log('Skipped: these tests use shell scripts.\n\nPassed: 0\nFailed: 0');
  process.exit(0);
}

const dir = path.join(__dirname, '..', '..', 'scripts', 'commit-scan');
const SCAN = path.join(dir, 'scan.js');
const INSTALL = path.join(dir, 'install.js');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'commit-scan-test-')));

const EMAIL = ['jo.bloggs', 'mailhost.io'].join('@');
const HOME_PATH = ['', 'Users', 'jbloggs', 'code'].join('/');
const HOST = ['db', 'prod', 'corp'].join('.');
const TERM = 'Bluebird Labs';
const SECRET = 'FAKE_SECRET_abc123';

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (err) {
    console.log(`  ✗ ${name}\n    Error: ${err.message}`);
    failed++;
  }
}

/** A folder for PATH holding node, git and optionally a gitleaks script. */
let bins = 0;
function binFolder(gitleaks) {
  const bin = path.join(root, `bin-${++bins}`);
  fs.mkdirSync(bin);
  fs.symlinkSync(process.execPath, path.join(bin, 'node'));
  if (gitleaks) fs.writeFileSync(path.join(bin, 'gitleaks'), `#!/usr/bin/env node\n${gitleaks}`, { mode: 0o755 });
  return bin;
}

const STAND_IN = `
const fs = require('fs'), path = require('path');
const args = process.argv.slice(2);
if (args[0] === 'version') process.exit(0);
const leaks = [];
const walk = dir => { for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
  const file = path.join(dir, entry.name);
  if (entry.isDirectory()) walk(file);
  else fs.readFileSync(file, 'utf8').split('\\n').forEach((line, i) => {
    if (line.includes('FAKE_SECRET')) leaks.push({ File: file, StartLine: i + 1, EndLine: i + 1, RuleID: 'fake-secret' });
  });
} };
walk('.');
fs.writeFileSync(args[args.indexOf('--report-path') + 1], JSON.stringify(leaks));
process.exit(leaks.length > 0 ? Number(args[args.indexOf('--exit-code') + 1]) : 0);`;

const systemPath = '/usr/bin:/bin';
const standIn = `${binFolder(STAND_IN)}:${systemPath}`;

let repos = 0;
function makeRepo({ PATH = standIn, blocklist = `# private\n\n${TERM}\nzork*\n`, install = true } = {}) {
  const base = path.join(root, `repo ${++repos}`); // The space checks quoting.
  const repo = path.join(base, 'work');
  const home = path.join(base, 'home');
  fs.mkdirSync(repo, { recursive: true });
  const list = path.join(home, '.config', 'staksmith', 'commit-blocklist.txt');
  fs.mkdirSync(path.dirname(list), { recursive: true });
  if (blocklist !== null) fs.writeFileSync(list, blocklist);
  const env = {
    PATH, HOME: home, TMPDIR: root, GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t'
  };
  const run = (command, args, options = {}) => spawnSync(command, args, { cwd: repo, env, encoding: 'utf8', ...options });
  const git = (...args) => {
    const result = run('git', args);
    assert.strictEqual(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
  };
  const stage = (file, text) => {
    write(file, text);
    git('add', '-A');
  };
  const commit = (...args) => run('git', ['commit', '-m', 'x', ...args]);
  const installHook = () => run(process.execPath, [INSTALL, repo]);
  git('init', '-q');
  if (install) assert.strictEqual(installHook().status, 0);
  return { repo, run, git, write, stage, commit, installHook, hooks: path.join(repo, '.git', 'hooks') };
}

function assertBlocked(result, ...expected) {
  assert.notStrictEqual(result.status, 0, 'the commit went through');
  for (const text of expected) assert.ok(result.stderr.includes(text), `expected "${text}" in: ${result.stderr}`);
  for (const value of [EMAIL, HOME_PATH, HOST, TERM, SECRET]) assert.ok(!result.stderr.includes(value), 'the output shows a private value');
}

function assertCommitted(result) {
  assert.strictEqual(result.status, 0, result.stderr);
}

console.log('\n=== Testing commit-scan ===\n');

test('a clean change commits', () => {
  const { stage, commit } = makeRepo();
  stage('a.txt', 'hello\n');
  assertCommitted(commit());
});

test('a staged secret blocks the commit and shows its place, not its value', () => {
  const { stage, commit } = makeRepo();
  stage('src/a.js', `one\ntwo\nkey = "${SECRET}"\n`);
  assertBlocked(commit(), 'src/a.js:3', 'fake-secret');
});

for (const [rule, value] of [['email', EMAIL], ['home-path', HOME_PATH], ['internal-host', HOST], ['internal-host', `http://${['nas', 'local'].join('.')}/x`], ['internal-host', ['192', '168', '4', '20'].join('.')], ['blocklist', TERM], ['blocklist', 'bluebird_labs'], ['blocklist', 'ZorkClient']]) {
  test(`a staged ${rule} blocks the commit (${value.length} characters)`, () => {
    const { stage, commit } = makeRepo();
    stage('a.txt', `fine\nsee ${value} here\n`);
    assertBlocked(commit(), 'a.txt:2', rule);
  });
}

test('lookalikes are not private information', () => {
  const { stage, commit } = makeRepo();
  stage('a.txt', [
    'git@github.com:a/b.git', 'user@example.com', 'icon@2x.png', 'pkg@1.2.3', '/Users/you/code', '.env.local', 'settings.local.json',
    'this.internal', 'http://host.docker.internal:80', 'version 1.10.0.0.1', '10.0.0.0/8', 'bluebirds labs', 'exzork'
  ].join('\n'));
  assertCommitted(commit());
});

test('a private term in a new file name blocks the commit and is masked', () => {
  const { stage, commit } = makeRepo();
  stage(`${TERM}.txt`, 'fine\n');
  assertBlocked(commit(), '***.txt (file name)', 'blocklist');
});

test('the staged content counts, not the working copy', () => {
  const { stage, write, commit } = makeRepo();
  stage('a.txt', `${SECRET}\n${EMAIL}\n`);
  write('a.txt', 'clean\n');
  assertBlocked(commit(), 'a.txt:1', 'a.txt:2');
});

test('an unstaged secret does not block a clean staged change', () => {
  const { stage, write, commit } = makeRepo();
  stage('a.txt', 'clean\n');
  write('a.txt', `${SECRET}\n`);
  assertCommitted(commit());
});

test('`git commit -a` and `git commit <file>` are scanned too', () => {
  const { stage, write, commit } = makeRepo();
  stage('a.txt', 'clean\n');
  assertCommitted(commit());
  write('a.txt', `${EMAIL}\n`);
  assertBlocked(commit('-a'), 'a.txt:1');
  assertBlocked(commit('a.txt'), 'a.txt:1');
});

test('only added lines count, also in renamed files', () => {
  const { git, stage, commit } = makeRepo({ install: false });
  const old = `${EMAIL}\n${SECRET}\n${'filler\n'.repeat(20)}`;
  stage('a.txt', old);
  assertCommitted(commit());
  assert.strictEqual(spawnSync(process.execPath, [INSTALL, git('rev-parse', '--show-toplevel')]).status, 0);
  stage('a.txt', `${old}new line\n`);
  assertCommitted(commit());
  git('mv', 'a.txt', 'b.txt');
  assertCommitted(commit());
  stage('b.txt', `top\n${old}new line\n${EMAIL}\n`);
  const result = commit();
  assertBlocked(result, 'b.txt:25');
  assert.ok(!result.stderr.includes('b.txt:2 '), result.stderr);
});

test('deletions, type changes and odd names keep files and lines matched up', () => {
  const { repo, git, write, stage, commit } = makeRepo();
  write('a-gone.txt', 'x\n');
  write('b-type.txt', 'x\n');
  stage('c mode.sh', 'x\n');
  assertCommitted(commit());
  fs.rmSync(path.join(repo, 'a-gone.txt'));
  fs.rmSync(path.join(repo, 'b-type.txt'));
  fs.symlinkSync('elsewhere', path.join(repo, 'b-type.txt'));
  fs.chmodSync(path.join(repo, 'c mode.sh'), 0o755);
  write('d empty.txt', '');
  stage('é "quoted"\n.txt', `ok\n${EMAIL}\n`);
  assert.match(git('diff', '--cached', '--name-status'), /^T/m);
  assertBlocked(commit(), 'é "quoted"?.txt:2', '1 finding.');
});

test('.gitattributes and git config cannot hide lines', () => {
  const { git, write, stage, commit } = makeRepo();
  git('config', 'diff.noprefix', 'true');
  git('config', 'diff.interHunkContext', '9');
  git('config', 'color.diff', 'always');
  write('.gitattributes', '*.txt -diff\n');
  stage('a.txt', `${EMAIL}\n`);
  assertBlocked(commit(), 'a.txt:1');
});

test('a home path after a compiler flag or an escape is found', () => {
  const { stage, commit } = makeRepo();
  stage('a.txt', `cc -I${HOME_PATH}\n"log\\n${HOME_PATH}"\nhttps://site.io/a${HOME_PATH}\n`);
  assertBlocked(commit(), 'a.txt:1', 'a.txt:2', '2 findings.');
});

test('a very long line does not stall the scan', () => {
  const { stage, run } = makeRepo();
  stage('a.txt', `${'a1b2c3d4'.repeat(125000)}\n${'-'.repeat(1e6)}\n`);
  assertCommitted(run(process.execPath, [SCAN, 'staged'], { timeout: 20000 }));
});

test('diff.relative does not hide files outside the current folder', () => {
  const { repo, git, write, stage, run } = makeRepo();
  git('config', 'diff.relative', 'true');
  write('top.txt', `${EMAIL}\n`);
  stage('sub/a.txt', 'clean\n');
  assertBlocked(run(process.execPath, [SCAN, 'staged'], { cwd: path.join(repo, 'sub') }), 'top.txt:1');
});

test('a merge commit only counts what is in neither parent', () => {
  const { git, write, stage, commit, run } = makeRepo();
  stage('f.txt', 'base\n');
  assertCommitted(commit());
  git('switch', '-q', '-c', 'other');
  write('g.txt', `${EMAIL}\n`);
  stage('f.txt', `${HOST}\nother\n`);
  assertCommitted(commit('--no-verify'));
  git('switch', '-q', '-');
  stage('f.txt', 'mine\n');
  assertCommitted(commit());
  assert.notStrictEqual(run('git', ['merge', 'other']).status, 0);
  stage('f.txt', `${HOST}\nmine\n${SECRET}\n`);
  assertBlocked(commit(), 'f.txt:3', '1 finding.');
  stage('f.txt', `${HOST}\nmine\nother\n`);
  assertCommitted(commit());
});

test('a binary file is named as not checked', () => {
  const { stage, commit } = makeRepo();
  stage('a.bin', Buffer.from([1, 0, 2]));
  const result = commit();
  assertCommitted(result);
  assert.match(result.stderr, /a\.bin is binary/);
});

test('an allowlisted match commits, and only that match', () => {
  const { write, stage, commit } = makeRepo();
  write('.commit-scan.json', JSON.stringify({ allow: [
    { rule: 'email', value: `*@${EMAIL.split('@')[1]}`, reason: 'test' },
    { rule: 'fake-secret', path: 'fixtures/**', reason: 'test' }
  ] }));
  stage('fixtures/a.txt', `${EMAIL}\n${SECRET}\n`);
  assertCommitted(commit());
  stage('b.txt', `${EMAIL}\n${SECRET}\n`);
  assertBlocked(commit(), 'b.txt:2', '1 finding.');
});

test('an unstaged allowlist does not count', () => {
  const { write, stage, commit } = makeRepo();
  stage('a.txt', `${EMAIL}\n`);
  write('.commit-scan.json', JSON.stringify({ allow: [{ rule: 'email', path: '**', reason: 'test' }] }));
  assertBlocked(commit(), 'a.txt:1');
});

test('an invalid allowlist blocks the commit', () => {
  for (const text of ['{', '{}', '{"allow":[{"rule":"email","reason":"x"}]}', '{"allow":[{"rule":"email","path":"**"}]}', '{"allow":[{"rule":"blocklist","value":"x","reason":"x"}]}']) {
    const { stage, commit } = makeRepo();
    stage('.commit-scan.json', text);
    assertBlocked(commit(), '.commit-scan.json');
  }
});

test('an empty or non-existent blocklist blocks the commit and explains the setup', () => {
  for (const blocklist of [null, '', '\n  \n# only a comment\n*\n']) {
    const { stage, commit } = makeRepo({ blocklist });
    stage('a.txt', 'clean\n');
    assertBlocked(commit(), 'commit-blocklist.txt', 'one private term per line');
  }
});

test('missing gitleaks blocks the commit', () => {
  const { stage, commit } = makeRepo({ PATH: `${binFolder()}:${systemPath}` });
  stage('a.txt', 'clean\n');
  assertBlocked(commit(), 'gitleaks is not installed');
});

test('a gitleaks error or skipped file blocks the commit', () => {
  for (const body of ['console.error("boom"); process.exit(1)', 'console.error("skipped a file")', '']) {
    const { stage, commit } = makeRepo({ PATH: `${binFolder(`${body}\n`)}:${systemPath}` });
    stage('a.txt', 'clean\n');
    assertBlocked(commit(), 'could not scan');
  }
});

test('commit messages and PR text can be scanned', () => {
  const { run, write } = makeRepo();
  const scan = (target, input) => run(process.execPath, [SCAN, 'text', target], { input });
  assert.strictEqual(scan('-', 'fix: a bug').status, 0);
  for (const value of [EMAIL, SECRET, TERM]) {
    const result = scan('-', `fine\n${value}\n`);
    assert.strictEqual(result.status, 1);
    assertBlocked(result, 'text:2');
  }
  write('body.md', EMAIL);
  assert.strictEqual(scan('body.md').status, 1);
  assert.strictEqual(scan('missing.md').status, 2);
});

test('the installer keeps an existing hook, which runs first, and can run twice', () => {
  const { repo, hooks, stage, commit, installHook } = makeRepo({ install: false });
  const hook = path.join(hooks, 'pre-commit');
  fs.mkdirSync(hooks, { recursive: true });
  fs.writeFileSync(hook, '#!/bin/sh\necho ran >> hook.log\n[ ! -f stop ] || exit 7\n[ ! -f add ] || { cp add added.txt; git add added.txt; }\n', { mode: 0o755 });
  for (let i = 0; i < 2; i++) assert.strictEqual(installHook().status, 0);
  stage('a.txt', 'clean\n');
  assertCommitted(commit());
  assert.strictEqual(fs.readFileSync(path.join(repo, 'hook.log'), 'utf8'), 'ran\n');

  fs.writeFileSync(path.join(repo, 'add'), EMAIL);
  stage('a.txt', 'clean again\n');
  fs.writeFileSync(path.join(repo, '.git', 'info', 'exclude'), 'add\n');
  spawnSync('git', ['reset', '-q', 'add'], { cwd: repo });
  assertBlocked(commit(), 'added.txt:1');

  fs.writeFileSync(path.join(repo, 'stop'), '');
  assert.notStrictEqual(commit().status, 0);
});

test('the installer never overwrites a second hook or a hooks folder it does not own', () => {
  const { git, hooks, installHook } = makeRepo();
  fs.writeFileSync(path.join(hooks, 'pre-commit'), 'other');
  fs.writeFileSync(path.join(hooks, 'pre-commit.local'), 'first');
  assert.strictEqual(installHook().status, 1);
  assert.strictEqual(fs.readFileSync(path.join(hooks, 'pre-commit.local'), 'utf8'), 'first');
  git('config', 'core.hooksPath', '.husky/_');
  const result = installHook();
  assert.strictEqual(result.status, 1);
  assert.match(result.stderr, /core\.hooksPath/);
});

test('the hook works from a linked worktree', () => {
  const { repo, git, stage, commit, run } = makeRepo();
  stage('a.txt', 'clean\n');
  assertCommitted(commit());
  const tree = `${repo}-tree`;
  git('worktree', 'add', '-q', tree);
  fs.writeFileSync(path.join(tree, 'b.txt'), EMAIL);
  assert.strictEqual(run('git', ['add', '-A'], { cwd: tree }).status, 0);
  assertBlocked(run('git', ['commit', '-m', 'x'], { cwd: tree }), 'b.txt:1');
});

const found = spawnSync('/bin/sh', ['-c', 'command -v gitleaks'], { encoding: 'utf8' }).stdout.trim();
if (!found) console.log('  - skipped the real gitleaks tests: not installed');
else {
  const realBin = binFolder();
  fs.symlinkSync(found, path.join(realBin, 'gitleaks'));
  const PATH = `${realBin}:${systemPath}`;
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const token = `ghp_${Array.from({ length: 36 }, (_, i) => letters[(i * 37 + 11) % letters.length]).join('')}`;

  test('real gitleaks: a token blocks the commit, whatever the repo tells gitleaks', () => {
    const { write, stage, commit } = makeRepo({ PATH });
    write('.gitleaks.toml', '[allowlist]\npaths = [".*"]\n');
    write('.gitleaksignore', 'src/a.js:github-pat:2\n');
    stage('src/a.js', `// fine\nconst t = "${token}"; // gitleaks:allow\n`);
    const result = commit();
    assertBlocked(result, 'src/a.js:2', 'github-pat');
    assert.ok(!result.stderr.includes(token));
  });

  test('real gitleaks: a token is found in files it skips by default', () => {
    const { write, stage, commit } = makeRepo({ PATH });
    const names = ['package-lock.json', 'yarn.lock', 'go.sum', 'a.svg', 'gitleaks.toml', 'node_modules/x/a.js'];
    for (const name of names) write(name, `fine\nconst t = "${token}";\n`);
    stage('a.txt', 'clean\n');
    assertBlocked(commit(), ...names.map(name => `${name}:2  github-pat`), `${names.length} findings.`);
  });

  test('real gitleaks: a token is found in files it skips by their first bytes', () => {
    const { write, stage, commit } = makeRepo({ PATH });
    const headers = { 'a.db': 'SQLite format 3\0', 'a.pdf': '%PDF-1.4', 'a.rtf': '{\\rtf1', 'a.zip': 'PK\x03\x04' };
    for (const [name, header] of Object.entries(headers)) write(name, `${header}\nconst t = "${token}";\n`);
    stage('a.txt', 'clean\n');
    assertBlocked(commit(), ...Object.keys(headers).map(name => `${name}:2  github-pat`), '4 findings.');
  });

  test('real gitleaks: hashes in go.sum are not secrets', () => {
    const { stage, commit } = makeRepo({ PATH });
    const hash = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 73 + 41) % 256)).toString('base64');
    stage('go.sum', `cloud.google.com/go/auth v0.17.0 h1:${hash}\n`);
    assertCommitted(commit());
  });

  test('real gitleaks: a clean change commits', () => {
    const { stage, commit } = makeRepo({ PATH });
    stage('a.txt', 'hello\n');
    assertCommitted(commit());
  });
}

test('no copies of scanned files are left behind', () => {
  assert.deepStrictEqual(fs.readdirSync(root).filter(name => /^commit-scan-/.test(name)), []);
});

fs.rmSync(root, { recursive: true, force: true });
console.log(`\nPassed: ${passed}\nFailed: ${failed}`);
process.exit(failed > 0 ? 1 : 0);
