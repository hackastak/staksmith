/**
 * Run one headless Claude session, cut off from the user's settings, plugins
 * and MCP servers.
 *
 * The session itself needs the real home folder to sign in. The commands it
 * runs don't: Claude Code's sandbox hides that folder and the shared temp folders
 * from them, blocks the network, and refuses to run anything unsandboxed.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { SHARED_DIRS, SUPERVISOR, assertInPlace, homeEnv, nodeRoot, safeEnv, toolsDir } = require('./sandbox');

const MINUTE = 60 * 1000;
const DENIED = [
  'Bash(git commit *)', 'Bash(git push *)', 'Bash(git checkout *)', 'Bash(git switch *)', 'Bash(git reset *)',
  'Bash(git stash *)', 'Bash(git config *)', 'Bash(gh *)',
  'Read(**/.env)', 'Read(**/.env.*)', 'Read(**/*.pem)', 'Read(**/*.key)', 'Read(~/.ssh/**)', 'Read(~/.aws/**)'
];
// Only the build loads project settings, for CLAUDE.md. Hooks are off in all of them: they
// run outside the sandbox, and could call a script the agent has edited.
const ROLES = {
  build: { tools: 'Bash,Read,Edit,Write,Grep,Glob', sources: 'project', mode: 'acceptEdits', budgetUsd: 5, timeoutMs: 45 * MINUTE },
  review: { tools: 'Read,Grep,Glob', sources: '', mode: 'dontAsk', budgetUsd: 2, timeoutMs: 15 * MINUTE },
  security: { tools: 'Read,Grep,Glob', sources: '', mode: 'dontAsk', budgetUsd: 2, timeoutMs: 15 * MINUTE }
};

function findExecutable(name, env) {
  if (name.includes(path.sep)) return name;
  const found = (env.PATH || '').split(path.delimiter).map(dir => path.join(dir, name)).find(file => fs.existsSync(file));
  if (!found) throw new Error(`cannot find "${name}" on PATH`);
  return found;
}

// Worktrees are inside the home folder, so Claude Code finds the user's own
// instructions there and takes them for the project's.
const PERSONAL_INSTRUCTIONS = ['CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', '.claude/CLAUDE.md', '.claude/AGENTS.md', '.claude/rules/**'];

function settings({ cwd, home, gitDir }) {
  const userHome = fs.realpathSync(os.homedir());
  return {
    disableAllHooks: true,
    claudeMdExcludes: PERSONAL_INSTRUCTIONS.map(file => path.join(userHome, file)),
    attribution: { commit: '', pr: '', sessionUrl: false },
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: false,
      excludedCommands: [],
      filesystem: {
        denyRead: ['~/', ...SHARED_DIRS],
        allowRead: [cwd, home, toolsDir(home), gitDir, nodeRoot()],
        allowWrite: [home],
        denyWrite: [path.join(cwd, '.git'), path.join(cwd, '.claude'), gitDir]
      },
      network: { allowedDomains: [], strictAllowlist: true, allowLocalBinding: false }
    }
  };
}

const shellQuote = value => `'${value.replace(/'/g, `'\\''`)}'`;

/** `home` is the throwaway home for the session's commands, `gitDir` the git directory its worktree belongs to. */
function runAgent({ role, cwd, home, gitDir, prompt, schema, resume, env = process.env }) {
  const { tools, sources, mode, budgetUsd, timeoutMs } = ROLES[role];
  const args = [
    '-p', '--output-format', 'json', '--model', env.FACTORY_MODEL || 'opus',
    '--setting-sources', sources, '--strict-mcp-config', '--tools', tools,
    '--permission-mode', mode, '--permission-prompts', 'none',
    '--settings', JSON.stringify(settings({ cwd, home, gitDir })),
    '--max-budget-usd', String(budgetUsd), '--json-schema', JSON.stringify(schema),
    '--disallowedTools', ...DENIED
  ];
  if (resume) args.push('--resume', resume);

  // Claude Code sources this before each command, so builds use the throwaway home.
  assertInPlace(cwd);
  const { bin, ...vars } = homeEnv(home);
  const envFile = path.join(bin, 'env.sh');
  const exports = Object.entries(vars).map(([name, value]) => `export ${name}=${shellQuote(value)}\n`);
  // The session needs its sign-in token, but its commands must not see it: they could
  // save it in a file for the gate, which has internet access, to send away.
  fs.writeFileSync(envFile, `unset CLAUDE_CODE_OAUTH_TOKEN\n${exports.join('')}export PATH=${shellQuote(bin)}:"$PATH"\n`);
  // Claude Code passes command output through its temp folder, which is in the hidden
  // /private/tmp by default. Without this, even `cat file` fails.
  const sessionTmp = path.join(bin, 'session');
  fs.mkdirSync(sessionTmp, { recursive: true });
  // Auto memory is shared by all of a repo's worktrees and written without asking. Left
  // on, an issue could plant instructions there for the user's own later sessions.
  const extra = { HOME: os.homedir(), CLAUDE_ENV_FILE: envFile, CLAUDE_CODE_TMPDIR: sessionTmp, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' };
  for (const name of ['CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CONFIG_DIR']) if (env[name]) extra[name] = env[name];

  const result = spawnSync(process.execPath, [SUPERVISOR, findExecutable(env.FACTORY_CLAUDE_BIN || 'claude', env), ...args], {
    cwd, input: prompt, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, env: safeEnv(env, extra)
  });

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
    // Null when unknown: a session that was killed or timed out reports nothing.
    costUsd: output.total_cost_usd ?? null,
    denials: (output.permission_denials || []).map(d => d.tool_input?.command || d.tool_name),
    data: failed ? null : output.structured_output,
    error: failed ? `${role} agent failed: ${String(detail).slice(0, 500)}` : null
  };
}

module.exports = { runAgent };
