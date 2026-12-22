/**
 * Tests for the PR lookup in scripts/statusline-stoplight/statusline.sh
 *
 * Puts a fake `gh` on PATH that logs its calls, so nothing reaches GitHub.
 *
 * Run with: node tests/scripts/statusline-pr-lookup.test.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const SCRIPT = process.env.STATUSLINE_SCRIPT || path.join(__dirname, '..', '..', 'scripts', 'statusline-stoplight', 'statusline.sh');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'statusline-pr-')));

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (err) {
    console.log(`  ✗ ${name}`);
    console.log(`    Error: ${err.message}`);
    failed++;
  }
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function git(cwd, ...args) {
  const result = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8' });
  assert.strictEqual(result.status, 0, result.stderr);
  return result.stdout.trim();
}

const bin = path.join(root, 'bin');
fs.mkdirSync(bin);
// Applies the script's own --jq filter to the canned response, as gh does.
fs.writeFileSync(path.join(bin, 'gh'), `#!/usr/bin/env node
const fs = require('fs'), { spawnSync } = require('child_process');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_GH + '/calls', args.join(' ').replace(/\\s+/g, ' ') + '\\n');
const data = JSON.parse(fs.readFileSync(process.env.FAKE_GH + '/data.json', 'utf8'));
let out;
if (args[0] === 'api') out = data.commitPulls;
else if (args[1] === 'list') out = data.search;
else out = /^\\d+$/.test(args[2]) ? data.byNumber : data.byBranch;
setTimeout(() => {
  if (!out) { if (args[0] === 'api') console.log('{"message":"No commit found"}'); process.exit(1); }
  const jq = spawnSync('jq', ['-r', args[args.indexOf('--jq') + 1]], { input: JSON.stringify(out), encoding: 'utf8' });
  process.stdout.write(jq.stdout);
  process.exit(jq.status);
}, data.delay || 0);
`, { mode: 0o755 });

const PR = { number: 42, url: 'https://github.com/me/demo/pull/42', isDraft: false, state: 'OPEN', reviewDecision: '', statusCheckRollup: [] };

let count = 0;
function setup(data) {
  const dir = path.join(root, `case-${++count}`);
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'feature');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'x');
  git(repo, 'remote', 'add', 'origin', 'git@github.com:me/demo.git');
  const sha = git(repo, 'rev-parse', 'HEAD');
  const set = next => fs.writeFileSync(path.join(dir, 'data.json'), JSON.stringify(next(sha)));
  set(data);
  const cache = path.join(dir, 'state', 'pr-cache');
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_GH: dir, STATUSLINE_STATE_DIR: path.join(dir, 'state') };
  delete env.STATUSLINE_NO_REFRESH;
  delete env.GH_HOST;
  const input = JSON.stringify({ session_id: 's', cwd: repo, workspace: { current_dir: repo, project_dir: repo } });
  const render = () => new Promise((resolve, reject) => {
    const child = spawn(SCRIPT, [], { env, cwd: repo });
    let out = '';
    child.stdout.on('data', chunk => (out += chunk));
    child.on('error', reject);
    child.on('close', () => resolve(out));
    child.stdin.end(input);
  });
  const calls = () => (fs.existsSync(path.join(dir, 'calls')) ? fs.readFileSync(path.join(dir, 'calls'), 'utf8').trim().split('\n') : []);
  const entries = () => (fs.existsSync(cache) ? fs.readdirSync(cache) : []);
  const settle = async () => {
    for (let i = 0; i < 100; i++) {
      const names = entries();
      const done = names.length === 1 && !names[0].endsWith('.lock');
      if (done && fs.statSync(path.join(cache, names[0])).size > 0) return path.join(cache, names[0]);
      await sleep(50);
    }
    throw new Error(`lookup did not finish: ${entries()}`);
  };
  const age = (file, seconds) => { const at = Date.now() / 1000 - seconds; fs.utimesSync(file, at, at); };
  return { render, calls, settle, set, age, cache };
}

/** Render once to start the lookup, wait for it, and return the next render. */
async function show(data) {
  const ctx = setup(data);
  await ctx.render();
  const file = await ctx.settle();
  return { ...ctx, file, text: await ctx.render() };
}

const checks = (...conclusions) => conclusions.map(conclusion => ({ conclusion }));
const restPull = (sha, fields = {}) => ({ number: 42, state: 'open', merge_commit_sha: 'f'.repeat(40), head: { sha }, ...fields });
const searchHit = (sha, fields = {}) => ({ ...PR, commits: [{ oid: sha }], ...fields });

async function main() {
  console.log('status line PR lookup:');

  const looks = {};
  await test('shows a different badge for each review and CI state', async () => {
    const states = {
      ready: {}, draft: { isDraft: true }, approved: { reviewDecision: 'APPROVED' }, changes: { reviewDecision: 'CHANGES_REQUESTED' },
      merged: { state: 'MERGED' }, passing: { statusCheckRollup: checks('SUCCESS') }, failing: { statusCheckRollup: checks('SUCCESS', 'FAILURE') },
      pending: { statusCheckRollup: checks('SUCCESS', '') }
    };
    await Promise.all(Object.entries(states).map(async ([name, fields]) => {
      const { text } = await show(() => ({ byBranch: { ...PR, ...fields } }));
      assert.match(text, /pull\/42/, `${name} links the PR`);
      looks[name] = text.slice(text.indexOf('#42')).split('\n')[0];
    }));
    assert.strictEqual(new Set(Object.values(looks)).size, Object.keys(states).length, JSON.stringify(looks));
  });

  await test('finds the PR by commit when the branch name does not match, with its review and CI state', async () => {
    const full = { ...PR, reviewDecision: 'APPROVED' };
    const { text } = await show(sha => ({ commitPulls: [restPull(sha)], byNumber: full, search: [searchHit(sha, full)] }));
    assert.strictEqual(text.slice(text.indexOf('#42')).split('\n')[0], looks.approved);
  });

  await test('prefers the one open PR, and shows nothing when the match is ambiguous', async () => {
    const closed = await show(sha => ({
      commitPulls: [restPull(sha, { number: 7, state: 'closed' }), restPull(sha)], byNumber: PR,
      search: [searchHit(sha, { number: 7, state: 'CLOSED' }), searchHit(sha)]
    }));
    assert.match(closed.text, /#42/);
    const two = await show(sha => ({
      commitPulls: [restPull(sha, { number: 7 }), restPull(sha)], byNumber: PR, search: [searchHit(sha, { number: 7 }), searchHit(sha)]
    }));
    assert.doesNotMatch(two.text, /#42|#7/);
  });

  await test('does not credit a merge commit to the PR it merged', async () => {
    const { text } = await show(sha => ({ commitPulls: [restPull('a'.repeat(40), { state: 'closed', merge_commit_sha: sha })], byNumber: { ...PR, state: 'MERGED' }, search: [searchHit('a'.repeat(40))] }));
    assert.doesNotMatch(text, /#42/);
  });

  await test('keeps a merged PR on screen after its branch is deleted', async () => {
    const ctx = await show(() => ({ byBranch: { ...PR, state: 'MERGED' } }));
    ctx.set(() => ({}));
    ctx.age(ctx.file, 90);
    assert.match(await ctx.render(), /#42/);
    for (let i = 0; i < 60 && Date.now() - fs.statSync(ctx.file).mtimeMs > 30000; i++) await sleep(50);
    assert.ok(Date.now() - fs.statSync(ctx.file).mtimeMs < 30000, 'the entry is renewed');
    assert.match(await ctx.render(), /#42/);
  });

  await test('refreshes after a minute, and not before', async () => {
    const ctx = await show(() => ({ byBranch: PR }));
    assert.strictEqual(ctx.calls().length, 1);
    ctx.set(() => ({ byBranch: { ...PR, isDraft: true } }));
    ctx.age(ctx.file, 90);
    await ctx.render();
    for (let i = 0; i < 60 && ctx.calls().length < 2; i++) await sleep(50);
    await sleep(300);
    const text = await ctx.render();
    assert.strictEqual(text.slice(text.indexOf('#42')).split('\n')[0], looks.draft);
    assert.strictEqual(ctx.calls().length, 2);
  });

  console.log('request volume:');

  await test('never uses the GitHub search, which costs far more than a lookup', async () => {
    const { calls } = await show(() => ({}));
    assert.deepStrictEqual(calls().filter(call => call.startsWith('pr list')), []);
    assert.strictEqual(calls().length, 2, calls().join('\n'));
  });

  await test('starts one lookup however many times it redraws meanwhile', async () => {
    const ctx = setup(() => ({ byBranch: PR, delay: 2500 }));
    await Promise.all(Array.from({ length: 6 }, () => ctx.render()));
    const file = await ctx.settle().catch(() => null);
    assert.strictEqual(ctx.calls().length, 1, `${ctx.calls().length} lookups`);
    assert.ok(file, 'the lookup finished and left no lock behind');
  });

  await test('recovers from a lock left by a lookup that died', async () => {
    const ctx = await show(() => ({ byBranch: PR }));
    fs.mkdirSync(`${ctx.file}.lock`);
    ctx.age(`${ctx.file}.lock`, 300);
    ctx.age(ctx.file, 90);
    await ctx.render();
    for (let i = 0; i < 60 && ctx.calls().length < 2; i++) await sleep(50);
    assert.strictEqual(ctx.calls().length, 2);
    await ctx.settle();
  });

  await sleep(200);
  fs.rmSync(root, { recursive: true, force: true });
  console.log(`\nPassed: ${passed}`);
  console.log(`Failed: ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

main();
