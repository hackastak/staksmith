/**
 * Tests for pre-bash-no-verify-block.js, run the way hooks.json runs it.
 *
 * Run with: node tests/hooks/pre-bash-no-verify-block.test.js
 */

const assert = require('assert');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..', '..');
const { hooks } = require('../../hooks/hooks.json');

const entry = hooks.PreToolUse.find(({ hooks: [hook] }) => hook.command.includes('pre-bash-no-verify-block.js'));
const args = [...entry.hooks[0].command.matchAll(/"([^"]+)"/g)].map(match => match[1].replace('${CLAUDE_PLUGIN_ROOT}', root));

function run(command) {
  const input = JSON.stringify({ tool_input: { command } });
  const env = { ...process.env, CLAUDE_PLUGIN_ROOT: root, STAKSMITH_HOOK_PROFILE: 'minimal', STAKSMITH_DISABLED_HOOKS: '' };
  return spawnSync('node', args, { input, encoding: 'utf8', env });
}

const BLOCKED = [
  'git commit --no-verify -m "fix: x"',
  'git commit -n -m "fix: x"',
  'git commit -m "fix: x" -n',
  'git commit -anm "fix: x"',
  'git commit --no-veri -m x',
  'git commit "--no-verify" -m x',
  'git add . && git commit -n -m x',
  'cd repo\ngit commit -n',
  'git -C repo commit -n',
  'git -c core.hooksPath=/dev/null commit -m x',
  'GIT_EDITOR=true /usr/bin/git commit -n',
  'git commit \\\n  --no-verify',
  'bash -c "git commit -n"',
  'echo $(git commit -n)',
  'cat <<EOF\ntext\nEOF\ngit commit -n'
];

const ALLOWED = [
  'git commit -m "fix: x"',
  'git commit -m "docs: explain --no-verify and -n"',
  'git commit -m -n',
  'git commit -mn',
  'git commit -am "fix: x" && grep -n foo file',
  'git commit --message --no-verify',
  'git commit -m x -- -n',
  'git commit --no-edit --amend',
  'git commit -m "$(cat <<\'EOF\'\ngit commit -n\nEOF\n)"',
  "cat > notes.md <<'EOF'\ngit commit --no-verify\nEOF",
  'git log -n 5',
  'git status # git commit -n',
  "it's an unclosed quote"
];

let passed = 0;
let failed = 0;
function check(command, status) {
  try {
    const result = run(command);
    assert.strictEqual(result.status, status, result.stderr);
    assert.strictEqual(result.stderr.includes('BLOCKED'), status === 2);
    passed++;
  } catch (err) {
    console.log(`  ✗ ${JSON.stringify(command)}\n    Error: ${err.message}`);
    failed++;
  }
}

console.log('\n=== Testing pre-bash-no-verify-block.js ===\n');
for (const command of BLOCKED) check(command, 2);
for (const command of ALLOWED) check(command, 0);
console.log(`\nPassed: ${passed}\nFailed: ${failed}`);
process.exit(failed > 0 ? 1 : 0);
