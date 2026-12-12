/**
 * Tests for skills/setup-hackastak/scripts/resolve-tracker.sh — the shared
 * resolver that says whether a vault project's backlog is GitHub Issues or the
 * vault. Convention: skills/setup-hackastak/github-tracked-projects.md.
 *
 * Each test builds a throwaway fixture vault and points the script at it via
 * VAULT_PATH, so runs never touch the real vault.
 */

const assert = require('assert');
const path = require('path');
const { spawnSync } = require('child_process');
const { REPO_ROOT, makeTempDir, writeFile, createRunner } = require('./lib/skill-test-utils');

const { test, done } = createRunner('Testing setup-hackastak resolve-tracker.sh');

const SCRIPT = path.join(REPO_ROOT, 'skills', 'setup-hackastak', 'scripts', 'resolve-tracker.sh');

function makeVault() {
  return makeTempDir('resolve-tracker-vault-');
}

function resolve(vault, name, env = {}) {
  const result = spawnSync('bash', [SCRIPT, name], {
    encoding: 'utf8',
    env: { ...process.env, VAULT_PATH: vault, ...env },
  });
  return { status: result.status, stdout: result.stdout || '', stderr: result.stderr || '' };
}

function resolveJson(vault, name, env) {
  const res = resolve(vault, name, env);
  assert.strictEqual(res.status, 0, `exit 0 expected, stderr: ${res.stderr}`);
  return JSON.parse(res.stdout);
}

function overview(frontmatter, body = '## References\n\n## Summary\n\n## History\n') {
  return `---\n${frontmatter}\n---\n\n${body}`;
}

test('overview note with issues: frontmatter resolves to github with the right repo', () => {
  const vault = makeVault();
  const dir = path.join(vault, '1. Projects', 'Stakdash');
  writeFile(
    path.join(dir, 'Stakdash.md'),
    overview('issues: hackastak/stakdash   # owner/repo; presence = GitHub-tracked\nrepo_path: ~/Developer/stakdash')
  );

  const out = resolveJson(vault, 'Stakdash', { HOME: '/home/tester' });
  assert.strictEqual(out.tracker, 'github');
  assert.strictEqual(out.repo, 'hackastak/stakdash');
  assert.strictEqual(out.repo_path, '/home/tester/Developer/stakdash', 'leading ~ expands to $HOME');
  assert.strictEqual(out.project_dir, dir);
  assert.strictEqual(out.overview_note, path.join(dir, 'Stakdash.md'));
});

test('quoted issues: values are unquoted', () => {
  const vault = makeVault();
  writeFile(path.join(vault, '1. Projects', 'Quoted', 'Quoted.md'), overview('issues: "hackastak/quoted"'));
  const out = resolveJson(vault, 'Quoted');
  assert.strictEqual(out.tracker, 'github');
  assert.strictEqual(out.repo, 'hackastak/quoted');
  assert.strictEqual(out.repo_path, null, 'missing repo_path is null');
});

test('project with only Backlog.md resolves to vault', () => {
  const vault = makeVault();
  const dir = path.join(vault, '1. Projects', 'RepoG');
  writeFile(path.join(dir, 'Backlog.md'), '# Backlog\n\n- [ ] something\n');

  const out = resolveJson(vault, 'RepoG');
  assert.strictEqual(out.tracker, 'vault');
  assert.strictEqual(out.overview_note, null);
  assert.strictEqual(out.repo, null);
  assert.strictEqual(out.repo_path, null);
  assert.strictEqual(out.project_dir, dir);
});

test('overview note without an issues: key resolves to vault', () => {
  const vault = makeVault();
  const dir = path.join(vault, '1. Projects', 'Citera');
  writeFile(path.join(dir, 'Citera.md'), overview('repo_path: ~/Developer/citera'));

  const out = resolveJson(vault, 'Citera');
  assert.strictEqual(out.tracker, 'vault');
  assert.strictEqual(out.overview_note, path.join(dir, 'Citera.md'));
  assert.strictEqual(out.repo, null);
});

test('issues: outside the frontmatter block is ignored', () => {
  const vault = makeVault();
  writeFile(
    path.join(vault, '1. Projects', 'Body', 'Body.md'),
    overview('repo_path: ~/x', '## Notes\n\nissues: hackastak/not-this\n')
  );
  assert.strictEqual(resolveJson(vault, 'Body').tracker, 'vault');
});

test('casing mismatch (stakdash -> Stakdash/) resolves correctly', () => {
  const vault = makeVault();
  const dir = path.join(vault, '1. Projects', 'Stakdash');
  writeFile(path.join(dir, 'Stakdash.md'), overview('issues: hackastak/stakdash'));

  const out = resolveJson(vault, 'stakdash');
  assert.strictEqual(out.tracker, 'github');
  assert.strictEqual(out.project_dir, dir);
  assert.strictEqual(out.overview_note, path.join(dir, 'Stakdash.md'));
});

test('overview note filename casing may differ from the folder', () => {
  const vault = makeVault();
  const dir = path.join(vault, '1. Projects', 'RepoG');
  writeFile(path.join(dir, 'repog.md'), overview('issues: hackastak/repog'));

  const out = resolveJson(vault, 'REPOG');
  assert.strictEqual(out.tracker, 'github');
  assert.strictEqual(out.overview_note, path.join(dir, 'repog.md'));
});

test('valid JSON is produced when folder names contain spaces and quotes', () => {
  const vault = makeVault();
  const dir = path.join(vault, '1. Projects', 'SmileStack "Site"');
  writeFile(path.join(dir, 'SmileStack "Site".md'), overview('issues: hackastak/smilestack-site\nrepo_path: /opt/my repos/site'));

  const out = resolveJson(vault, 'smilestack "site"');
  assert.strictEqual(out.tracker, 'github');
  assert.strictEqual(out.project_dir, dir);
  assert.strictEqual(out.overview_note, path.join(dir, 'SmileStack "Site".md'));
  assert.strictEqual(out.repo_path, '/opt/my repos/site');
});

test('CRLF line endings are tolerated', () => {
  const vault = makeVault();
  writeFile(path.join(vault, '1. Projects', 'Win', 'Win.md'), '---\r\nissues: hackastak/win\r\n---\r\n');
  const out = resolveJson(vault, 'Win');
  assert.strictEqual(out.tracker, 'github');
  assert.strictEqual(out.repo, 'hackastak/win');
});

test('unknown project exits non-zero with a message on stderr', () => {
  const vault = makeVault();
  writeFile(path.join(vault, '1. Projects', 'Other', 'Other.md'), overview('issues: a/b'));
  const res = resolve(vault, 'missing');
  assert.notStrictEqual(res.status, 0);
  assert.strictEqual(res.stdout, '');
  assert.match(res.stderr, /no project folder/i);
});

test('missing argument exits non-zero with usage', () => {
  const res = resolve(makeVault(), '');
  assert.notStrictEqual(res.status, 0);
  assert.match(res.stderr, /usage/i);
});

done();
