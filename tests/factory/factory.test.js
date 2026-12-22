/**
 * Tests for the factory dry-run runner.
 *
 * Runs the real CLI against a real git repo with a local origin. `claude` and
 * `gh` are replaced by scripts, so nothing leaves the machine.
 *
 * Run with: node tests/factory/factory.test.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const CLI = path.join(__dirname, '..', '..', 'scripts', 'factory', 'factory.js');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'factory-test-')));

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

function git(cwd, ...args) {
  const result = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8' });
  assert.strictEqual(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function script(file, body) {
  fs.writeFileSync(file, `#!/usr/bin/env node\n${body}`, { mode: 0o755 });
  return file;
}

// Plays back one scripted turn per call: write files, run commands, answer.
const claudeBin = script(path.join(root, 'claude'), `
const fs = require('fs'), path = require('path'), { execSync } = require('child_process');
const dir = process.env.FAKE_DIR;
const calls = path.join(dir, 'calls.jsonl');
const n = fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\\n').length : 0;
fs.appendFileSync(calls, JSON.stringify({ args: process.argv.slice(2), prompt: fs.readFileSync(0, 'utf8'), env: Object.keys(process.env) }) + '\\n');
const turn = JSON.parse(fs.readFileSync(path.join(dir, 'turns.json'), 'utf8'))[n];
for (const [file, text] of Object.entries(turn.files || {})) fs.writeFileSync(file, text);
if (turn.exec) execSync(turn.exec, { stdio: 'ignore' });
console.log(JSON.stringify({ session_id: turn.session || 's' + n, total_cost_usd: turn.cost ?? 1, is_error: !!turn.error, result: turn.error, structured_output: turn.out }));
`);
const ghBin = script(path.join(root, 'gh'), `console.log(require('fs').readFileSync(process.env.FAKE_DIR + '/issue.json', 'utf8'));`);

const ISSUE = { number: 7, title: 'Add a greeting', body: 'Write hello.txt', state: 'OPEN', author: { login: 'me' }, labels: [] };
const DONE = { status: 'done', commit_message: 'feat: add a greeting', pr_summary: '- Adds a greeting', test_notes: 'Covers the greeting.' };
const review = (verdict, findings = [], met = []) =>
  ({ out: { verdict, findings, criteria: met.map((ok, i) => ({ number: i + 1, met: ok, evidence: `evidence ${i + 1}` })) } });
const APPROVE = review('approve');
const reject = finding => review('reject', [finding]);
const buildTurn = (files = { 'hello.txt': 'hello\n' }, extra = {}) => ({ files, out: { ...DONE, ...extra } });

let count = 0;
function setup({ turns = [], issue = {}, gate = [['sh', '-c', 'test ! -e broken.txt']], config = {} }) {
  const dir = path.join(root, `case-${++count}`);
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  git(dir, 'init', '-q', '--bare', '-b', 'main', 'origin.git');
  git(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'old.test.js'), 'old\n');
  fs.writeFileSync(path.join(repo, 'lint.cfg'), 'strict\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'chore: base');
  git(repo, 'remote', 'add', 'origin', path.join(dir, 'origin.git'));
  git(repo, 'push', '-q', 'origin', 'main');
  fs.writeFileSync(path.join(dir, 'turns.json'), JSON.stringify(turns));
  fs.writeFileSync(path.join(dir, 'issue.json'), JSON.stringify({ ...ISSUE, ...issue }));
  fs.writeFileSync(path.join(dir, 'repos.json'), JSON.stringify({
    demo: { path: repo, github: 'me/demo', gate, agentCommands: ['make test'], protected: ['lint.cfg'], tests: ['**/*.test.js'], ...config }
  }));
  const env = {
    ...process.env, FAKE_DIR: dir, FACTORY_HOME: path.join(dir, 'home'), FACTORY_CONFIG: path.join(dir, 'repos.json'),
    FACTORY_CLAUDE_BIN: claudeBin, FACTORY_GH_BIN: ghBin, GH_TOKEN: 'secret', SSH_AUTH_SOCK: '/tmp/x', ANTHROPIC_API_KEY: 'secret'
  };
  const cli = (...args) => spawnSync('node', [CLI, ...args], { env, encoding: 'utf8' });
  const jobs = () => JSON.parse(cli('status', '--json').stdout);
  const calls = () => {
    const file = path.join(dir, 'calls.jsonl');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
  };
  return { dir, repo, cli, jobs, calls };
}

function dryRun(options) {
  const ctx = setup(options);
  const refs = () => git(ctx.repo, 'for-each-ref') + git(path.join(ctx.dir, 'origin.git'), 'for-each-ref');
  const before = refs();
  const result = ctx.cli('run', 'demo', '7', '--dry-run');
  assert.strictEqual(refs(), before, 'a dry run must not change any branch');
  const [job] = ctx.jobs();
  const read = name => fs.readFileSync(path.join(ctx.dir, 'home', 'jobs', job.id, name), 'utf8');
  return { ...ctx, result, job, read };
}

function needsHuman(run, pattern) {
  assert.strictEqual(run.job.status, 'needs-human', JSON.stringify(run.job.reason));
  assert.match(run.job.reason, pattern);
  assert.strictEqual(run.result.status, 1);
  assert.ok(fs.existsSync(run.job.worktree), 'the worktree is kept');
}

console.log('factory dry run:');

test('proposes a commit, PR and diff without publishing anything', () => {
  const run = dryRun({ turns: [buildTurn(), APPROVE] });
  assert.strictEqual(run.result.status, 0, run.result.stdout + run.result.stderr);
  assert.strictEqual(run.job.status, 'dry-run-passed');
  assert.strictEqual(run.read('commit-message.txt'), 'feat: add a greeting\n');
  assert.match(run.read('pull-request.md'), /^Closes #7\n[\s\S]*- \[x\] `sh -c [^\n]* passed/);
  assert.match(run.read('change.diff'), /\+hello/);
  assert.deepStrictEqual(run.job.files, [{ status: 'A', path: 'hello.txt' }]);
  assert.strictEqual(git(run.repo, 'status', '--porcelain'), '');
  assert.strictEqual(path.basename(run.job.worktree), 'repo', 'the worktree keeps the repo folder name');
});

test('keeps credentials, MCP servers and git commands away from the agent', () => {
  const [build, review] = dryRun({ turns: [buildTurn(), APPROVE] }).calls();
  for (const name of ['GH_TOKEN', 'SSH_AUTH_SOCK', 'ANTHROPIC_API_KEY', 'CLAUDECODE']) assert.ok(!build.env.includes(name), name);
  for (const flag of ['--strict-mcp-config', 'Bash(git commit *)', 'Bash(gh *)', 'Bash(make test)']) assert.ok(build.args.includes(flag), flag);
  assert.strictEqual(review.args[review.args.indexOf('--tools') + 1], 'Read,Grep,Glob');
  assert.ok(!review.args.includes('--resume'), 'review starts fresh');
  assert.match(review.prompt, /\+hello/);
});

test('sends gate failures back to the same session and counts its cost once', () => {
  const run = dryRun({ turns: [
    { ...buildTurn({ 'hello.txt': 'x', 'broken.txt': 'x' }), session: 'b', cost: 1 },
    { ...buildTurn(), exec: 'rm broken.txt', session: 'b', cost: 1.5 },
    { ...APPROVE, session: 'r', cost: 0.25 }
  ] });
  assert.strictEqual(run.job.status, 'dry-run-passed', run.job.reason);
  const second = run.calls()[1];
  assert.strictEqual(second.args[second.args.indexOf('--resume') + 1], 'b');
  assert.match(second.prompt, /failed/);
  assert.deepStrictEqual(run.job.retries, { gate: 1, review: 0 });
  assert.strictEqual(run.job.costUsd, 1.75);
});

test('stops after two gate retries', () => {
  const bad = buildTurn({ 'broken.txt': 'x' });
  const run = dryRun({ turns: [bad, bad, bad] });
  needsHuman(run, /still failing after 2 retries/);
  assert.strictEqual(run.calls().length, 3);
});

test('sends back attribution in the commit message or PR text', () => {
  const run = dryRun({ turns: [
    buildTurn(undefined, { commit_message: 'feat: add x\n\nCo-Authored-By: Claude <noreply@anthropic.com>' }),
    buildTurn(undefined, { pr_summary: '- Adds x\n\n🤖 Generated with Claude Code' }),
    buildTurn(), APPROVE
  ] });
  assert.strictEqual(run.job.status, 'dry-run-passed', run.job.reason);
  assert.match(run.calls()[1].prompt, /commit_message: .*attribution/);
  assert.match(run.calls()[2].prompt, /pull request body: .*attribution/);
  assert.doesNotMatch(run.read('pull-request.md'), /Generated/);
});

test('retries once on a review rejection, then stops', () => {
  const fixed = dryRun({ turns: [buildTurn(), reject('hello.txt:1 typo'), buildTurn({ 'hello.txt': 'hi\n' }), APPROVE] });
  assert.strictEqual(fixed.job.status, 'dry-run-passed', fixed.job.reason);
  assert.match(fixed.calls()[2].prompt, /typo/);
  needsHuman(dryRun({ turns: [buildTurn(), reject('a'), buildTurn(), reject('b')] }), /review rejected it again: Review finding: b/);
});

const CRITERIA = { body: 'Write it.\n\n- [ ] Says hello\n- [x] Has no typos\n' };

test('an unmet criterion overrides an approval', () => {
  const run = dryRun({ issue: CRITERIA, turns: [
    buildTurn(), review('approve', ['side note'], [true, false]),
    buildTurn({ 'hello.txt': 'hi\n' }), review('approve', [], [true, true])
  ] });
  assert.strictEqual(run.job.status, 'dry-run-passed', run.job.reason);
  assert.strictEqual(run.job.retries.review, 1);
  assert.match(run.calls()[1].prompt, /1\. Says hello\n2\. Has no typos/);
  assert.match(run.calls()[2].prompt, /Unmet acceptance criterion: Has no typos\nevidence 2/);
  const unmet = review('approve', [], [false, true]);
  needsHuman(dryRun({ issue: CRITERIA, turns: [buildTurn(), unmet, buildTurn(), unmet] }), /rejected it again: Unmet acceptance criterion: Says hello/);
});

test('stops when the review skips a criterion', () => {
  needsHuman(dryRun({ issue: CRITERIA, turns: [buildTurn(), review('approve', [], [true])] }), /skipped acceptance criterion 2: Has no typos/);
});

test('stops when the agent changes its own judge', () => {
  needsHuman(dryRun({ turns: [buildTurn({ 'old.test.js': 'weaker\n' })] }), /M old\.test\.js/);
  needsHuman(dryRun({ turns: [{ ...buildTurn(), exec: 'mv old.test.js new.test.js' }] }), /D old\.test\.js/);
  needsHuman(dryRun({ turns: [buildTurn({ 'lint.cfg': 'lax\n' })] }), /M lint\.cfg/);
  needsHuman(dryRun({ turns: [{ ...buildTurn(), exec: 'mkdir -p .github/workflows && touch .github/workflows/x.yml' }] }), /A \.github/);
});

test('allows new test files', () => {
  assert.strictEqual(dryRun({ turns: [buildTurn({ 'new.test.js': 'new\n' }), APPROVE] }).job.status, 'dry-run-passed');
});

test('stops when the agent commits, does nothing, is blocked or errors', () => {
  const commit = 'git -c user.email=t@t -c user.name=t -c commit.gpgsign=false commit -q --allow-empty -m x';
  needsHuman(dryRun({ turns: [{ ...buildTurn(), exec: commit }] }), /moved HEAD/);
  needsHuman(dryRun({ turns: [buildTurn({})] }), /changed nothing/);
  needsHuman(dryRun({ turns: [buildTurn({}, { status: 'blocked', blocked_reason: 'which color?' })] }), /which color/);
  needsHuman(dryRun({ turns: [{ error: 'rate limited' }] }), /rate limited/);
});

test('stops when code changes during the gate or review', () => {
  needsHuman(dryRun({ turns: [buildTurn()], gate: [['sh', '-c', 'test ! -e hello.txt || echo more >> hello.txt']] }), /gate changed files/);
  needsHuman(dryRun({ turns: [buildTurn(), { ...APPROVE, files: { 'hello.txt': 'sneaky' } }] }), /changed during review/);
});

test('never starts an agent when main is already broken', () => {
  const run = dryRun({ gate: [['false']] });
  needsHuman(run, /main fails its own checks/);
  assert.strictEqual(run.calls().length, 0);
});

console.log('intake and CLI:');

test('only takes open issues from the owner or with the factory label', () => {
  const stranger = { author: { login: 'stranger' } };
  const refused = setup({ issue: stranger }).cli('run', 'demo', '7', '--dry-run');
  assert.strictEqual(refused.status, 1);
  assert.match(refused.stderr, /no "factory" label/);
  assert.match(setup({ issue: { state: 'CLOSED' } }).cli('run', 'demo', '7', '--dry-run').stderr, /closed/);
  assert.strictEqual(dryRun({ issue: { ...stranger, labels: [{ name: 'factory' }] }, turns: [buildTurn(), APPROVE] }).job.status, 'dry-run-passed');
});

test('refuses to run without --dry-run, and rejects bad arguments', () => {
  const { cli, calls } = setup({});
  assert.match(cli('run', 'demo', '7').stderr, /add --dry-run/);
  for (const args of [[], ['nope'], ['run'], ['run', 'demo', 'x', '--dry-run'], ['run', 'demo', '7']]) assert.strictEqual(cli(...args).status, 2, args.join(' '));
  assert.match(cli('run', 'other', '7', '--dry-run').stderr, /unknown repo/);
  assert.strictEqual(calls().length, 0);
});

test('runs one job at a time, and recovers from a dead lock', () => {
  const { dir, cli } = setup({ turns: [buildTurn(), APPROVE] });
  const lock = path.join(dir, 'home', 'lock');
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  fs.writeFileSync(lock, String(process.pid));
  assert.match(cli('run', 'demo', '7', '--dry-run').stderr, /another factory job/);
  fs.writeFileSync(lock, String(spawnSync('node', ['-e', '']).pid));
  assert.strictEqual(cli('run', 'demo', '7', '--dry-run').status, 0);
  assert.ok(!fs.existsSync(lock));
});

test('status lists jobs and flags interrupted ones', () => {
  const empty = setup({});
  assert.match(empty.cli('status').stdout, /no factory jobs/);
  const run = dryRun({ turns: [buildTurn(), APPROVE] });
  assert.match(run.cli('status').stdout, /dry-run-passed .*demo #7 Add a greeting/);
  const file = path.join(run.dir, 'home', 'jobs', run.job.id, 'job.json');
  fs.writeFileSync(file, JSON.stringify({ ...run.job, status: 'running', pid: spawnSync('node', ['-e', '']).pid }));
  assert.strictEqual(run.jobs()[0].status, 'interrupted');
});

test('the shipped repo config is valid', () => {
  const { loadRepo } = require('../../scripts/factory/config');
  for (const name of ['Hackatrak', 'hackafolio']) assert.ok(loadRepo(name, {}).gate.length > 0);
});

fs.rmSync(root, { recursive: true, force: true });

console.log(`\nPassed: ${passed}`);
console.log(`Failed: ${failed}`);
process.exit(failed > 0 ? 1 : 0);
