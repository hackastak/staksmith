/**
 * One dry-run job: issue -> worktree -> build -> gate -> review -> proposed commit and PR.
 * Stops before any commit, push or PR.
 *
 * The agent works in one worktree. Each gate and each review gets its own fresh
 * checkout of a snapshot of it, so nothing the diff leaves out, such as an ignored
 * file or a tampered tool, can affect the result. The gate runs agent-written code,
 * so the review never uses the gate's checkout.
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const { runAgent } = require('./agent');
const { lintCommitMessage, lintPullRequest } = require('./lint-message');
const { BUILD_SCHEMA, REVIEW_SCHEMA, acceptanceCriteria, buildPrompt, fixPrompt, hasInvisible, hiddenWords, reviewPrompt, withoutComments } = require('./prompts');
const { assertAvailable, isInPlace, runSandboxed, toolsDir } = require('./sandbox');
const { createJob, removeTree, unlockTree } = require('./store');
const { changedFiles, commonDir, createSource, createWorktree, diff, findWorktree, head, patch, removeWorktree, snapshot } = require('./workspace');

/** A job's own git repo, in the job's folder. */
const SOURCE = 'source.git';
const MAX_RETRIES = { gate: 2, review: 1 };
const GATE_TIMEOUT_MS = 20 * 60 * 1000;
const ALWAYS_PROTECTED = ['.github/**', '**/.claude/**', '**/.mcp.json', '**/CLAUDE.md', '**/AGENTS.md', '**/.gitignore', '**/.gitattributes', '**/.gitmodules'];

/** Stops the job and leaves the worktree for a person to look at. */
class NeedsHuman extends Error {}

const HISTORY_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { issue(number: $number) {
    lastEditedAt bodyText
    labels: timelineItems(last: 100, itemTypes: [LABELED_EVENT]) { nodes { ... on LabeledEvent { createdAt label { name } } } }
    renames: timelineItems(last: 1, itemTypes: [RENAMED_TITLE_EVENT]) { nodes { ... on RenamedTitleEvent { createdAt } } }
  } }
}`;

/**
 * The label approves the text as GitHub showed it then. The author can still edit
 * it, or have hidden some of it. Call this after reading the issue, so an edit
 * made in between is caught.
 */
function assertLabelCovers(issue, repo, gh) {
  const { number } = issue;
  const [owner, name] = repo.github.split('/');
  const { lastEditedAt, bodyText, labels, renames } = gh([
    'api', 'graphql', '-f', `query=${HISTORY_QUERY}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${number}`
  ]).data.repository.issue;
  const latest = times => Math.max(0, ...times.filter(Boolean).map(time => Date.parse(time)));
  const labeled = latest(labels.nodes.filter(node => node.label.name === 'factory').map(node => node.createdAt));
  const edited = latest([lastEditedAt, ...renames.nodes.map(node => node.createdAt)]);
  if (labeled === 0) throw new Error(`cannot tell when issue #${number} got its "factory" label, remove it and add it again`);
  // Times are in whole seconds, so a tie counts as edited.
  if (edited >= labeled) throw new Error(`issue #${number} was edited after it got the "factory" label, read it again, then remove the label and add it back`);
  const relabel = 'Edit the issue, then remove the "factory" label and add it back';
  if (hasInvisible(`${issue.title}${issue.body}`)) throw new Error(`issue #${number} contains invisible characters. ${relabel}`);
  const hidden = hiddenWords(issue.body, bodyText);
  if (hidden.length > 0) throw new Error(`issue #${number} contains text that GitHub doesn't show, such as a link address or a hidden note: "${hidden.join(' ').slice(0, 300)}". ${relabel}`);
}

function fetchIssue(repo, number, env = process.env) {
  const gh = args => {
    const result = spawnSync(env.FACTORY_GH_BIN || 'gh', args, { encoding: 'utf8', timeout: 60000, env });
    if (result.status !== 0) throw new Error(`cannot read issue #${number}: ${(result.stderr || result.error?.message || '').trim()}`);
    return JSON.parse(result.stdout);
  };
  const issue = gh(['issue', 'view', String(number), '-R', repo.github, '--json', 'number,title,body,state,author,labels']);
  if (issue.state !== 'OPEN') throw new Error(`issue #${number} is ${issue.state.toLowerCase()}`);
  const owner = repo.github.split('/')[0].toLowerCase();
  if (issue.author.login.toLowerCase() !== owner) {
    if (!issue.labels.some(label => label.name === 'factory')) {
      throw new Error(`issue #${number} was written by ${issue.author.login} and has no "factory" label`);
    }
    // Whoever added the label read the issue on GitHub, which doesn't show these.
    if (issue.body.includes('<!--')) throw new Error(`issue #${number} contains an HTML comment, which GitHub hides. Remove it, then remove the "factory" label and add it back`);
    assertLabelCovers(issue, repo, gh);
  }
  issue.body = withoutComments(issue.body);
  if (acceptanceCriteria(issue).length === 0) {
    throw new Error(`issue #${number} has no acceptance criteria to review against, add a list under an "Acceptance criteria" heading`);
  }
  return issue;
}

/**
 * Match a path against `*` and `**`. Unlike path.matchesGlob it includes
 * dotfiles, ignores case as macOS does, and works on Node 18.
 */
function matchesGlob(file, glob) {
  const source = glob.replace(/\*\*\/|\*\*|\*|[.+?^${}()|[\]\\]/g, token => {
    if (token === '**/') return '(?:.*/)?';
    if (token === '**') return '.*';
    return token === '*' ? '[^/]*' : `\\${token}`;
  });
  return new RegExp(`^${source}$`, 'is').test(file);
}

/** Changes a job may not make: CI and gate config, any test that already exists, and nested repos. */
function protectedChanges(files, repo) {
  const matches = (file, globs) => globs.some(glob => matchesGlob(file, glob));
  return files
    .filter(file => file.nested || matches(file.path, [...ALWAYS_PROTECTED, ...repo.protected]) || (file.status !== 'A' && matches(file.path, repo.tests)))
    .map(file => `${file.status} ${file.path}`);
}

/** Run commands in order, stopping at the first failure. */
function runCommands(commands, repo, { timeoutMs = GATE_TIMEOUT_MS, ...options }) {
  const results = [];
  for (const command of commands) {
    const started = Date.now();
    const localhost = repo.gateWithLocalhost.includes(command);
    const run = runSandboxed(command, { ...options, localhost, timeoutMs });
    const output = `${run.stdout || ''}${run.stderr || ''}${run.error ? `\n${run.error.message}` : ''}`;
    // A timeout can come with status 0, when the command ended but something it started kept the output open.
    const ok = run.status === 0 && !run.error;
    results.push({ command: command.join(' '), ok, seconds: Math.round((Date.now() - started) / 1000), output });
    if (!ok) break;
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

function composePullRequest(issue, result, checks) {
  const lines = checks.map(check => `- [x] \`${check.command}\` passed`).join('\n');
  return {
    title: result.commit_message.trim(),
    body: `Closes #${issue.number}\n\n## What\n${result.pr_summary.trim()}\n\n## Test plan\n${lines}\n\n${result.test_notes.trim()}\n`
  };
}

/** Copy a home folder. On APFS this is a clone, so it takes no time or space. */
function cloneHome(from, to) {
  const result = spawnSync('/bin/cp', ['-cRp', from, to], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`cannot copy ${from}: ${result.stderr.trim()}`);
  return to;
}

function runJob({ repo, issueNumber, paths, log = () => {}, env = process.env }) {
  assertAvailable();
  const issue = fetchIssue(repo, issueNumber, env);
  const criteria = acceptanceCriteria(issue);
  log(`#${issue.number} has ${criteria.length} acceptance criteria`);
  commonDir(repo.path); // Fails if the path is wrong, before a job is recorded.
  const store = createJob(paths.state, { repo: repo.name, issue: issue.number, title: issue.title, dryRun: true });
  const { job } = store;
  const root = path.join(paths.worktrees, job.id);
  fs.mkdirSync(root, { recursive: true });
  const inRoot = (...parts) => path.join(fs.realpathSync(root), ...parts);
  // Hackatrak credits a session to the folder it ran in, so keep the repo's name.
  const folder = path.basename(repo.path);
  const gitDir = inRoot(SOURCE);
  const allChecks = [...repo.setup, ...repo.gate, ...repo.gateWithLocalhost];
  const cleanHome = inRoot('home-clean');
  const agentHome = inRoot('home-agent');
  let checkouts = 0;
  let work;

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

  const commands = (name, list, options) => step(name, record => {
    const results = runCommands(list, repo, { ...options, readable: [gitDir], env });
    record.ok = results.every(result => result.ok);
    record.commands = results.map(({ command, ok, seconds }) => ({ command, ok, seconds }));
    store.write(`${job.steps.length}-${name}.log`, results.map(r => `$ ${r.command}\n${r.output}`).join('\n'));
    return results;
  });

  const agent = (role, options) => step(role, record => {
    const run = runAgent({ role, home: agentHome, gitDir, env, ...options });
    store.write(`${job.steps.length}-${role}.json`, run.raw);
    // A resumed session reports its running total, so keep one figure per session.
    const session = run.sessionId || `${role}-${job.steps.length}`;
    job.sessions[session] = Math.max(job.sessions[session] || 0, run.costUsd ?? 0);
    if (run.costUsd === null) job.costIncomplete = true;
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

  /** Give `use` a fresh checkout and a path for a home, then delete both. Paths are never reused. */
  const inCleanCopy = (base, tree, use) => {
    const name = `check-${++checkouts}`;
    const copy = createWorktree(gitDir, inRoot(name, folder), base, tree);
    const home = inRoot(`home-${name}`);
    try {
      return use(copy, home);
    } finally {
      removeWorktree(copy);
      removeTree(inRoot(name));
      removeTree(home);
      removeTree(toolsDir(home));
    }
  };

  /** Prove main is healthy first, so a broken baseline never costs an agent run. */
  const baseline = base => {
    const results = inCleanCopy(base, undefined, copy => {
      const run = commands('baseline', allChecks, { cwd: copy.dir, home: cleanHome });
      if (run.every(result => result.ok) && changedFiles(copy, base, snapshot(copy)).length > 0) throw new NeedsHuman('the baseline checks change tracked files');
      return run;
    });
    if (!results.every(result => result.ok)) throw new NeedsHuman(`main fails its own checks: ${failingOutput(results)[0].slice(0, 500)}`);
  };

  const build = base => {
    let prompt = buildPrompt(issue, repo);
    let resume;
    for (;;) {
      const run = agent('build', { cwd: work.dir, prompt, schema: BUILD_SCHEMA, resume });
      const result = run.data;
      resume = run.sessionId;
      if (head(work) !== base) throw new NeedsHuman('the build agent moved HEAD');
      if (result.status === 'blocked') throw new NeedsHuman(`build agent is blocked: ${result.blocked_reason || 'no reason given'}`);

      const tree = snapshot(work);
      const files = changedFiles(work, base, tree);
      if (files.length === 0) throw new NeedsHuman('the build agent changed nothing');
      const offLimits = protectedChanges(files, repo);
      if (offLimits.length > 0) throw new NeedsHuman(`protected files changed: ${offLimits.join(', ')}`);

      const gate = inCleanCopy(base, tree, (copy, home) => {
        const checks = commands('gate', allChecks, { cwd: copy.dir, home: cloneHome(cleanHome, home) });
        // A failed check may leave files behind. Its failure is what the agent needs to hear about.
        if (checks.every(check => check.ok) && snapshot(copy) !== tree) throw new NeedsHuman('the gate changed files, so the tested code is not the code under review');
        const pullRequest = composePullRequest(issue, result, checks.slice(repo.setup.length));
        const options = { extraTypes: repo.extraTypes };
        const failures = [
          ...failingOutput(checks),
          ...lintCommitMessage(result.commit_message, options).map(error => `commit_message: ${error}`),
          ...lintPullRequest(pullRequest, { ...options, issue: issue.number }).filter(error => error.startsWith('body:')).map(error => `pull request ${error}`)
        ];
        return { kind: 'gate', problems: failures, pullRequest };
      });

      const outcome = gate.problems.length > 0 ? gate : inCleanCopy(base, tree, copy => {
        const review = agent('review', { cwd: copy.dir, prompt: reviewPrompt(issue, diff(copy, base, tree)), schema: REVIEW_SCHEMA }).data;
        if (snapshot(copy) !== tree || head(copy) !== base) throw new NeedsHuman('the code changed during review');
        store.save({ criteria: review.criteria });
        return { kind: 'review', problems: reviewProblems(review, criteria), done: { pullRequest: gate.pullRequest, files, change: patch(copy, base, tree), notes: review.findings } };
      });

      if (outcome.problems.length === 0) return outcome.done;
      if (!retry(outcome.kind)) {
        const reason = outcome.kind === 'gate' ? `still failing after ${MAX_RETRIES.gate} retries` : 'review rejected it again';
        throw new NeedsHuman(`${reason}: ${outcome.problems.join(' | ').slice(0, 1000)}`);
      }
      prompt = fixPrompt(outcome.problems);
    }
  };

  try {
    const base = step('worktree', () => createSource(repo.path, gitDir));
    store.save({ base });
    baseline(base);
    work = createWorktree(gitDir, inRoot(folder), base);
    store.save({ worktree: work.dir });
    cloneHome(cleanHome, agentHome);
    if (repo.setup.length > 0 && !commands('setup', repo.setup, { cwd: work.dir, home: agentHome }).every(r => r.ok)) throw new NeedsHuman('setup failed');

    const { pullRequest, files, change, notes } = build(base);
    store.write('commit-message.txt', `${pullRequest.title}\n`);
    store.write('pull-request.md', pullRequest.body);
    store.write('change.diff', change);
    store.save({ status: 'dry-run-passed', stage: 'done', files, reviewNotes: notes });
  } catch (error) {
    store.save({ status: error instanceof NeedsHuman ? 'needs-human' : 'failed', reason: error.message });
  }
  try {
    for (const home of [cleanHome, agentHome]) for (const dir of [home, toolsDir(home)]) removeTree(dir);
    // A passed job is fully described by its saved diff. Otherwise keep the worktree to look at.
    if (job.status === 'dry-run-passed' || !work) cleanJob(repo, job, paths, store.file('.'));
  } catch (error) {
    // The result is already saved, and leftovers must not hide it.
    log(`could not clean up, run "factory clean" later: ${error.message}`);
  }
  store.save({ finishedAt: new Date().toISOString() });
  return { job, dir: path.dirname(store.file('job.json')) };
}

/** Remove a finished job's worktrees, saving its diff first if it has none. Returns true if there was anything to remove. */
function cleanJob(repo, job, paths, jobDir) {
  const root = path.join(paths.worktrees, job.id);
  if (!fs.existsSync(root)) return false;
  const folder = path.basename(repo.path);
  const real = fs.realpathSync(root);
  // Older jobs used worktrees of the user's own repo.
  const source = fs.existsSync(path.join(real, SOURCE)) ? path.join(real, SOURCE) : repo.path;
  const dir = path.join(real, folder);
  const work = findWorktree(source, dir);
  const copies = fs.readdirSync(real).filter(name => name.startsWith('check-')).map(name => findWorktree(source, path.join(real, name, folder)));
  const saved = path.join(jobDir, 'change.diff');
  if (!work && fs.existsSync(dir) && !fs.existsSync(saved)) {
    throw new Error(`git no longer knows the worktree ${dir}, so its changes cannot be saved. Copy what you need, then delete ${real}`);
  }
  if (work && isInPlace(work.dir) && !fs.existsSync(saved)) {
    // Git can't take a snapshot of a file it can't read.
    unlockTree(work.dir);
    fs.writeFileSync(saved, patch(work, job.base, snapshot(work)));
  }
  for (const workspace of [work, ...copies]) if (workspace) removeWorktree(workspace);
  removeTree(real);
  return true;
}

module.exports = { cleanJob, matchesGlob, protectedChanges, runCommands, runJob };
