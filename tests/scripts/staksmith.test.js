/**
 * Tests for scripts/staksmith.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const SCRIPT = path.join(__dirname, '..', '..', 'scripts', 'staksmith.js');

function runCli(args, options = {}) {
  const envOverrides = {
    ...(options.env || {})
  };

  if (typeof envOverrides.HOME === 'string' && !('USERPROFILE' in envOverrides)) {
    envOverrides.USERPROFILE = envOverrides.HOME;
  }

  if (typeof envOverrides.USERPROFILE === 'string' && !('HOME' in envOverrides)) {
    envOverrides.HOME = envOverrides.USERPROFILE;
  }

  return spawnSync('node', [SCRIPT, ...args], {
    encoding: 'utf8',
    cwd: options.cwd || process.cwd(),
    maxBuffer: 10 * 1024 * 1024,
    env: {
      ...process.env,
      ...envOverrides
    }
  });
}

function createTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function parseJson(stdout) {
  return JSON.parse(stdout.trim());
}

function runTest(name, fn) {
  try {
    fn();
    console.log(`  ✓ ${name}`);
    return true;
  } catch (error) {
    console.log(`  ✗ ${name}`);
    console.error(`    ${error.message}`);
    return false;
  }
}

function main() {
  console.log('\n=== Testing staksmith.js ===\n');

  let passed = 0;
  let failed = 0;

  const tests = [
    [
      'shows top-level help',
      () => {
        const result = runCli(['--help']);
        assert.strictEqual(result.status, 0);
        assert.match(result.stdout, /staksmith selective-install CLI/);
        assert.match(result.stdout, /list-installed/);
        assert.match(result.stdout, /doctor/);
      }
    ],
    [
      'delegates explicit install command',
      () => {
        const result = runCli(['install', '--dry-run', '--json', 'typescript']);
        assert.strictEqual(result.status, 0, result.stderr);
        const payload = parseJson(result.stdout);
        assert.strictEqual(payload.dryRun, true);
        assert.strictEqual(payload.plan.mode, 'legacy-compat');
        assert.deepStrictEqual(payload.plan.legacyLanguages, ['typescript']);
        assert.ok(payload.plan.selectedModuleIds.includes('framework-language'));
      }
    ],
    [
      'routes implicit top-level args to install',
      () => {
        const result = runCli(['--dry-run', '--json', 'typescript']);
        assert.strictEqual(result.status, 0, result.stderr);
        const payload = parseJson(result.stdout);
        assert.strictEqual(payload.dryRun, true);
        assert.strictEqual(payload.plan.mode, 'legacy-compat');
        assert.deepStrictEqual(payload.plan.legacyLanguages, ['typescript']);
        assert.ok(payload.plan.selectedModuleIds.includes('framework-language'));
      }
    ],
    [
      'delegates plan command',
      () => {
        const result = runCli(['plan', '--list-profiles', '--json']);
        assert.strictEqual(result.status, 0, result.stderr);
        const payload = parseJson(result.stdout);
        assert.ok(Array.isArray(payload.profiles));
        assert.ok(payload.profiles.length > 0);
      }
    ],
    [
      'delegates lifecycle commands',
      () => {
        const homeDir = createTempDir('staksmith-cli-home-');
        const projectRoot = createTempDir('staksmith-cli-project-');
        const result = runCli(['list-installed', '--json'], {
          cwd: projectRoot,
          env: { HOME: homeDir }
        });
        assert.strictEqual(result.status, 0, result.stderr);
        const payload = parseJson(result.stdout);
        assert.deepStrictEqual(payload.records, []);
      }
    ],
    [
      'delegates session-inspect command',
      () => {
        const homeDir = createTempDir('staksmith-cli-home-');
        const sessionsDir = path.join(homeDir, '.claude', 'sessions');
        fs.mkdirSync(sessionsDir, { recursive: true });
        fs.writeFileSync(path.join(sessionsDir, '2026-03-13-a1b2c3d4-session.tmp'), '# staksmith Session\n\n**Branch:** feat/staksmith-cli\n');

        const result = runCli(['session-inspect', 'claude:latest'], {
          env: { HOME: homeDir }
        });

        assert.strictEqual(result.status, 0, result.stderr);
        const payload = parseJson(result.stdout);
        assert.strictEqual(payload.adapterId, 'claude-history');
        assert.strictEqual(payload.workers[0].branch, 'feat/staksmith-cli');
      }
    ],
    [
      'supports help for a subcommand',
      () => {
        const result = runCli(['help', 'repair']);
        assert.strictEqual(result.status, 0, result.stderr);
        assert.match(result.stdout, /Usage: node scripts\/repair\.js/);
      }
    ],
    [
      'fails on unknown commands instead of treating them as installs',
      () => {
        const result = runCli(['bogus']);
        assert.strictEqual(result.status, 1);
        assert.match(result.stderr, /Unknown command: bogus/);
      }
    ],
    [
      'fails on unknown help subcommands',
      () => {
        const result = runCli(['help', 'bogus']);
        assert.strictEqual(result.status, 1);
        assert.match(result.stderr, /Unknown command: bogus/);
      }
    ],
    [
      'routes log-decision to this repo and writes a record',
      () => {
        const repo = createTempDir('staksmith-logdec-');
        spawnSync('git', ['init'], { cwd: repo, stdio: 'pipe' });
        const result = runCli(['log-decision', '--session', 'sx', 'chose the CLI path'], { cwd: repo });
        assert.strictEqual(result.status, 0, result.stderr);
        const dir = path.join(repo, 'docs', 'audit', 'sessions');
        const file = fs.readdirSync(dir).find(n => n.endsWith('--sx.md'));
        assert.ok(file, 'record file created');
        assert.match(fs.readFileSync(path.join(dir, file), 'utf8'), /## Decisions\n\n- chose the CLI path/);
      }
    ]
  ];

  for (const [name, fn] of tests) {
    if (runTest(name, fn)) {
      passed += 1;
    } else {
      failed += 1;
    }
  }

  console.log(`\nResults: Passed: ${passed}, Failed: ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

main();
