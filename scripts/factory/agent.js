/**
 * Run one headless Claude session, cut off from the user's credentials,
 * settings, plugins and MCP servers.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const MINUTE = 60 * 1000;
const DENIED = [
  'Bash(git commit *)', 'Bash(git push *)', 'Bash(git checkout *)', 'Bash(git switch *)', 'Bash(git reset *)',
  'Bash(git stash *)', 'Bash(git config *)', 'Bash(gh *)',
  'Read(**/.env)', 'Read(**/.env.*)', 'Read(**/*.pem)', 'Read(**/*.key)', 'Read(~/.ssh/**)', 'Read(~/.aws/**)'
];
const ROLES = {
  build: { tools: 'Bash,Read,Edit,Write,Grep,Glob', mode: 'acceptEdits', budgetUsd: 5, timeoutMs: 45 * MINUTE },
  review: { tools: 'Read,Grep,Glob', mode: 'dontAsk', budgetUsd: 2, timeoutMs: 15 * MINUTE }
};

/**
 * Drop GitHub, SSH and API-key access. Session variables from a parent Claude
 * go too, but a subscription token has to stay or the agent can't sign in.
 */
function agentEnv(env, emptyDir) {
  const kept = Object.entries(env).filter(([key]) =>
    key === 'CLAUDE_CODE_OAUTH_TOKEN' || key === 'CLAUDE_CONFIG_DIR' || !/^(CLAUDE|ANTHROPIC_|GH_|GITHUB_|SSH_)/.test(key));
  return { ...Object.fromEntries(kept), GH_CONFIG_DIR: emptyDir, GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: 'false' };
}

function runAgent({ role, cwd, prompt, schema, allow = [], resume, env = process.env }) {
  const { tools, mode, budgetUsd, timeoutMs } = ROLES[role];
  const args = [
    '-p', '--output-format', 'json', '--model', env.FACTORY_MODEL || 'opus',
    '--setting-sources', 'project', '--strict-mcp-config', '--tools', tools,
    '--permission-mode', mode, '--permission-prompts', 'none',
    '--settings', JSON.stringify({ attribution: { commit: '', pr: '', sessionUrl: false } }),
    '--max-budget-usd', String(budgetUsd), '--json-schema', JSON.stringify(schema),
    '--disallowedTools', ...DENIED
  ];
  if (allow.length > 0) args.push('--allowedTools', ...allow.map(command => `Bash(${command})`));
  if (resume) args.push('--resume', resume);

  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-gh-'));
  let result;
  try {
    result = spawnSync(env.FACTORY_CLAUDE_BIN || 'claude', args, {
      cwd, input: prompt, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, env: agentEnv(env, emptyDir)
    });
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }

  let output = {};
  try {
    output = JSON.parse(result.stdout);
  } catch {
    // Reported below: no output means no structured_output.
  }
  const failed = result.error || result.status !== 0 || output.is_error || !output.structured_output;
  const detail = result.error?.message || (output.is_error && output.result) || output.subtype || (result.stderr || '').trim() || `exit ${result.status}`;
  return {
    raw: result.stdout || '',
    sessionId: output.session_id,
    costUsd: output.total_cost_usd || 0,
    denials: (output.permission_denials || []).map(d => d.tool_input?.command || d.tool_name),
    data: failed ? null : output.structured_output,
    error: failed ? `${role} agent failed: ${String(detail).slice(0, 500)}` : null
  };
}

module.exports = { agentEnv, runAgent };
