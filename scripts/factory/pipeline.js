/**
 * One dry-run job: issue -> worktree -> build -> gate -> review -> proposed commit and PR.
 * Stops before any commit, push or PR.
 */

const path = require('path');
const { spawnSync } = require('child_process');

const { runAgent } = require('./agent');
const { lintCommitMessage, lintPullRequest } = require('./lint-message');
const { BUILD_SCHEMA, REVIEW_SCHEMA, acceptanceCriteria, buildPrompt, fixPrompt, reviewPrompt } = require('./prompts');
const { createJob } = require('./store');
const { changedFiles, createWorktree, diff, head, snapshot } = require('./workspace');

const MAX_RETRIES = { gate: 2, review: 1 };
const GATE_TIMEOUT_MS = 20 * 60 * 1000;
const ALWAYS_PROTECTED = ['.github/**', '.claude/**', '**/CLAUDE.md', '**/AGENTS.md', '.gitignore', '.gitattributes'];

/** Stops the job and leaves the worktree for a person to look at. */
class NeedsHuman extends Error {}

function fetchIssue(repo, number, env = process.env) {
  const args = ['issue', 'view', String(number), '-R', repo.github, '--json', 'number,title,body,state,author,labels'];
  const result = spawnSync(env.FACTORY_GH_BIN || 'gh', args, { encoding: 'utf8', timeout: 60000 });
  if (result.status !== 0) throw new Error(`cannot read issue #${number}: ${(result.stderr || result.error?.message || '').trim()}`);
  const issue = JSON.parse(result.stdout);
  if (issue.state !== 'OPEN') throw new Error(`issue #${number} is ${issue.state.toLowerCase()}`);
  const owner = repo.github.split('/')[0].toLowerCase();
  const labeled = issue.labels.some(label => label.name === 'factory');
  if (!labeled && issue.author.login.toLowerCase() !== owner) {
    throw new Error(`issue #${number} was written by ${issue.author.login} and has no "factory" label`);
  }
  return issue;
}

/** Files a job may not touch: CI and gate config, plus any test that already exists. */
function protectedChanges(files, repo) {
  const matches = (file, globs) => globs.some(glob => path.matchesGlob(file, glob));
  return files
    .filter(file => matches(file.path, [...ALWAYS_PROTECTED, ...repo.protected]) || (file.status !== 'A' && matches(file.path, repo.tests)))
    .map(file => `${file.status} ${file.path}`);
}

function runCommands(commands, cwd) {
  const results = [];
  for (const [command, ...args] of commands) {
    const started = Date.now();
    const run = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: GATE_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, CI: 'true' } });
    const output = `${run.stdout || ''}${run.stderr || ''}${run.error ? `\n${run.error.message}` : ''}`;
    results.push({ command: [command, ...args].join(' '), ok: run.status === 0, seconds: Math.round((Date.now() - started) / 1000), output });
    if (run.status !== 0) break;
  }
  return results;
}

/**
 * What a review found wrong; empty means approved. An unmet criterion always
 * counts, even when the reviewer approved the change anyway.
 */
function reviewProblems(review, criteria) {
  const problems = [];
  criteria.forEach((text, i) => {
    const entries = review.criteria.filter(entry => entry.number === i + 1);
    if (entries.length === 0) throw new NeedsHuman(`the review skipped acceptance criterion ${i + 1}: ${text}`);
    for (const entry of entries.filter(e => !e.met)) problems.push(`Unmet acceptance criterion: ${text}\n${entry.evidence}`);
  });
  if (review.verdict === 'approve' && problems.length === 0) return [];
  problems.push(...review.findings.map(finding => `Review finding: ${finding}`));
  return problems.length > 0 ? problems : ['The review rejected this without giving a reason.'];
}

function composePullRequest(issue, result, gate) {
  const checks = gate.map(check => `- [x] \`${check.command}\` passed`).join('\n');
  return {
    title: result.commit_message.trim(),
    body: `Closes #${issue.number}\n\n## What\n${result.pr_summary.trim()}\n\n## Test plan\n${checks}\n\n${result.test_notes.trim()}\n`
  };
}

function runJob({ repo, issueNumber, paths, log = () => {}, env = process.env }) {
  const issue = fetchIssue(repo, issueNumber, env);
  const store = createJob(paths.state, { repo: repo.name, issue: issue.number, title: issue.title, dryRun: true });
  const { job } = store;
  // Hackatrak credits a session to the folder it ran in, so keep the repo's name.
  const dir = path.join(paths.worktrees, job.id, path.basename(repo.path));

  const step = (stage, action) => {
    store.save({ stage });
    log(`${stage}...`);
    const started = Date.now();
    const record = { stage, startedAt: new Date(started).toISOString() };
    try {
      return action(record);
    } finally {
      record.seconds = Math.round((Date.now() - started) / 1000);
      job.steps.push(record);
      store.save({});
    }
  };

  const gate = (name, commands) => step(name, record => {
    const results = runCommands(commands, dir);
    record.ok = results.every(result => result.ok);
    record.commands = results.map(({ command, ok, seconds }) => ({ command, ok, seconds }));
    store.write(`${job.steps.length}-${name}.log`, results.map(r => `$ ${r.command}\n${r.output}`).join('\n'));
    return results;
  });

  const agent = (role, options) => step(role, record => {
    const run = runAgent({ role, cwd: dir, env, ...options });
    store.write(`${job.steps.length}-${role}.json`, run.raw);
    // A resumed session reports its running total, so keep one figure per session.
    const session = run.sessionId || `${role}-${job.steps.length}`;
    job.sessions[session] = Math.max(job.sessions[session] || 0, run.costUsd);
    job.costUsd = Object.values(job.sessions).reduce((sum, cost) => sum + cost, 0);
    record.ok = !run.error;
    record.denials = run.denials;
    if (run.error) throw new NeedsHuman(run.error);
    return run;
  });

  const retry = kind => {
    if (job.retries[kind] >= MAX_RETRIES[kind]) return false;
    job.retries[kind]++;
    return true;
  };

  const failingOutput = results => results.filter(r => !r.ok).map(r => `\`${r.command}\` failed:\n${r.output.slice(-6000)}`);

  const build = base => {
    const allow = repo.agentCommands;
    let prompt = buildPrompt(issue, repo);
    let resume;
    for (;;) {
      const run = agent('build', { prompt, schema: BUILD_SCHEMA, allow, resume });
      const result = run.data;
      resume = run.sessionId;
      if (head(dir) !== base) throw new NeedsHuman('the build agent moved HEAD');
      if (result.status === 'blocked') throw new NeedsHuman(`build agent is blocked: ${result.blocked_reason || 'no reason given'}`);

      const tree = snapshot(dir);
      const files = changedFiles(dir, base, tree);
      if (files.length === 0) throw new NeedsHuman('the build agent changed nothing');
      const offLimits = protectedChanges(files, repo);
      if (offLimits.length > 0) throw new NeedsHuman(`protected files changed: ${offLimits.join(', ')}`);

      const checks = gate('gate', repo.gate);
      if (snapshot(dir) !== tree) throw new NeedsHuman('the gate changed files, so the tested code is not the code under review');
      const pullRequest = composePullRequest(issue, result, checks);
      const options = { extraTypes: repo.extraTypes };
      const problems = [
        ...failingOutput(checks),
        ...lintCommitMessage(result.commit_message, options).map(error => `commit_message: ${error}`),
        ...lintPullRequest(pullRequest, { ...options, issue: issue.number }).filter(error => error.startsWith('body:')).map(error => `pull request ${error}`)
      ];
      if (problems.length > 0) {
        if (!retry('gate')) throw new NeedsHuman(`still failing after ${MAX_RETRIES.gate} retries: ${problems[0].slice(0, 300)}`);
        prompt = fixPrompt(problems);
        continue;
      }

      const change = diff(dir, base, tree);
      const review = agent('review', { prompt: reviewPrompt(issue, change), schema: REVIEW_SCHEMA }).data;
      if (snapshot(dir) !== tree || head(dir) !== base) throw new NeedsHuman('the code changed during review');
      const rejected = reviewProblems(review, acceptanceCriteria(issue));
      store.save({ criteria: review.criteria });
      if (rejected.length === 0) return { pullRequest, files, change, notes: review.findings };
      if (!retry('review')) throw new NeedsHuman(`review rejected it again: ${rejected.join(' | ').slice(0, 1000)}`);
      prompt = fixPrompt(rejected);
    }
  };

  try {
    const base = step('worktree', () => createWorktree(repo.path, dir));
    store.save({ worktree: dir, base });
    // Prove main is healthy first, so a broken baseline never costs an agent run.
    const baseline = gate('baseline', [...repo.setup, ...repo.gate]);
    if (!baseline.every(result => result.ok)) throw new NeedsHuman(`main fails its own checks: ${failingOutput(baseline)[0].slice(0, 500)}`);
    if (changedFiles(dir, base, snapshot(dir)).length > 0) throw new NeedsHuman('the baseline checks change tracked files');

    const { pullRequest, files, change, notes } = build(base);
    store.write('commit-message.txt', `${pullRequest.title}\n`);
    store.write('pull-request.md', pullRequest.body);
    store.write('change.diff', change);
    store.save({ status: 'dry-run-passed', stage: 'done', files, reviewNotes: notes });
  } catch (error) {
    store.save({ status: error instanceof NeedsHuman ? 'needs-human' : 'failed', reason: error.message });
  }
  store.save({ finishedAt: new Date().toISOString() });
  return { job, dir: path.dirname(store.file('job.json')) };
}

module.exports = { protectedChanges, runJob };
