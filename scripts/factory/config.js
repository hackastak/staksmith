/**
 * Where the factory keeps things, and which repos it may work on.
 *
 * Worktrees live outside ~/.claude because Claude Code treats that directory
 * as protected, and outside ~/Developer so Hackatrak doesn't list each one as
 * a second copy of the repo. It still credits their commits and sessions.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const expandHome = p => (p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p);

function paths(env = process.env) {
  const home = env.FACTORY_HOME;
  return {
    state: home || path.join(os.homedir(), '.claude', 'staksmith', 'factory'),
    worktrees: home ? path.join(home, 'worktrees') : path.join(os.homedir(), '.staksmith-factory', 'worktrees')
  };
}

function loadRepo(name, env = process.env) {
  const file = env.FACTORY_CONFIG || path.join(__dirname, 'repos.json');
  const repos = JSON.parse(fs.readFileSync(file, 'utf8'));
  const key = String(name).toLowerCase();
  if (!Object.hasOwn(repos, key)) throw new Error(`unknown repo "${name}", configured: ${Object.keys(repos).join(', ')}`);
  const repo = repos[key];
  for (const field of ['path', 'github']) {
    if (typeof repo[field] !== 'string' || !repo[field]) throw new Error(`${key}: "${field}" is required`);
  }
  if (!Array.isArray(repo.gate) || repo.gate.length === 0) throw new Error(`${key}: "gate" needs at least one command`);
  return { setup: [], gateWithLocalhost: [], protected: [], tests: [], extraTypes: [], ...repo, name: key, path: expandHome(repo.path) };
}

module.exports = { loadRepo, paths };
