#!/usr/bin/env node
/**
 * factory - turn a GitHub issue into a tested, reviewed change.
 *
 * Usage:
 *   node scripts/factory/factory.js run <repo> <issue> --dry-run
 *   node scripts/factory/factory.js status [--json]
 *   node scripts/factory/factory.js clean
 *
 * Only dry runs exist so far: the job stops with a proposed commit message, PR
 * text and diff. It never commits, pushes or writes to GitHub. `clean` removes the
 * worktrees of jobs that stopped, after saving their diffs.
 *
 * Exit codes: 0 passed, 1 needs a human or failed, 2 usage error.
 */

const path = require('path');

const { loadRepo, paths } = require('./config');
const { cleanJob, runJob } = require('./pipeline');
const { acquireLock, listJobs } = require('./store');

const USAGE = 'usage: factory run <repo> <issue> --dry-run | factory status [--json] | factory clean';
const cost = job => `${job.costIncomplete ? 'at least ' : ''}$${job.costUsd.toFixed(2)}`;

function run(args) {
  const [name, issue, ...flags] = args;
  if (!name || !/^[1-9]\d*$/.test(issue || '') || flags.join(' ') !== '--dry-run') {
    console.error(flags.length === 0 && issue ? `only dry runs are supported, add --dry-run\n${USAGE}` : USAGE);
    return 2;
  }
  const repo = loadRepo(name);
  const release = acquireLock(paths().state);
  try {
    const { job, dir } = runJob({ repo, issueNumber: Number(issue), paths: paths(), log: line => console.log(`[factory] ${line}`) });
    console.log(`\n${job.status}: ${job.repo} #${job.issue} ${job.title}`);
    if (job.reason) console.log(`reason:   ${job.reason}`);
    console.log(`cost:     ${cost(job)} (estimate), retries: gate ${job.retries.gate}, review ${job.retries.review}`);
    if (job.worktree && job.status !== 'dry-run-passed') console.log(`worktree: ${job.worktree}`);
    console.log(`job:      ${dir}`);
    return job.status === 'dry-run-passed' ? 0 : 1;
  } finally {
    release();
  }
}

function status(args) {
  const jobs = listJobs(paths().state);
  if (args[0] === '--json') console.log(JSON.stringify(jobs, null, 2));
  else if (jobs.length === 0) console.log('no factory jobs yet');
  else for (const job of jobs) console.log(`${job.status.padEnd(15)} ${job.stage.padEnd(9)} ${cost(job).padStart(15)}  ${job.repo} #${job.issue} ${job.title}`);
  return 0;
}

function clean() {
  const release = acquireLock(paths().state);
  try {
    const jobs = listJobs(paths().state).filter(job => job.status !== 'running');
    let failed = 0;
    const removed = jobs.filter(job => {
      try {
        return cleanJob(loadRepo(job.repo), job, paths(), path.join(paths().state, 'jobs', job.id));
      } catch (error) {
        failed++;
        console.error(`[factory] cannot clean ${job.id}: ${error.message}`);
        return false;
      }
    });
    console.log(`removed the worktrees of ${removed.length} job${removed.length === 1 ? '' : 's'}, their diffs are in ${path.join(paths().state, 'jobs')}`);
    return failed > 0 ? 1 : 0;
  } finally {
    release();
  }
}

function main() {
  const [command, ...args] = process.argv.slice(2);
  try {
    if (command === 'run') process.exitCode = run(args);
    else if (command === 'status') process.exitCode = status(args);
    else if (command === 'clean' && args.length === 0) process.exitCode = clean();
    else {
      console.error(USAGE);
      process.exitCode = 2;
    }
  } catch (error) {
    console.error(`[factory] ${error.message}`);
    process.exitCode = 1;
  }
}

main();
