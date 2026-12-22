/**
 * Job state on disk. Only the runner writes here; agents never see the path.
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

function writeJson(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/** Allow one job at a time. A lock left by a dead process is taken over. */
function acquireLock(stateDir) {
  fs.mkdirSync(stateDir, { recursive: true });
  const file = path.join(stateDir, 'lock');
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(file, String(process.pid), { flag: 'wx' });
      return () => fs.rmSync(file, { force: true });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const pid = Number(fs.readFileSync(file, 'utf8'));
      if (pid && isAlive(pid)) throw new Error(`another factory job is running (pid ${pid})`);
      fs.rmSync(file, { force: true });
    }
  }
  throw new Error('could not take the factory lock');
}

function createJob(stateDir, fields) {
  const now = new Date().toISOString();
  const id = `${fields.repo}-${fields.issue}-${now.replace(/\D/g, '').slice(0, 17)}`;
  const dir = path.join(stateDir, 'jobs', id);
  fs.mkdirSync(dir, { recursive: true });
  const job = {
    id, ...fields, pid: process.pid, status: 'running', stage: 'intake', reason: null,
    startedAt: now, finishedAt: null, retries: { gate: 0, review: 0 }, costUsd: 0, costIncomplete: false, sessions: {}, steps: []
  };
  const save = changes => {
    Object.assign(job, changes);
    writeJson(path.join(dir, 'job.json'), job);
  };
  const file = name => path.join(dir, name);
  save({});
  return { job, save, file, write: (name, text) => fs.writeFileSync(file(name), text) };
}

function listJobs(stateDir) {
  const root = path.join(stateDir, 'jobs');
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root)
    .map(id => path.join(root, id, 'job.json'))
    .filter(file => fs.existsSync(file))
    .map(file => JSON.parse(fs.readFileSync(file, 'utf8')))
    .map(job => (job.status === 'running' && !isAlive(job.pid) ? { ...job, status: 'interrupted' } : job))
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

/** Undo permissions that stop us reading or deleting files. Links are not followed. */
function unlockTree(dir) {
  spawnSync('/bin/chmod', ['-R', 'u+rwX', dir]);
}

/** Delete a job's files. Go marks its module cache read-only, and agents can lock folders too, so undo that first. */
function removeTree(dir) {
  unlockTree(dir);
  fs.rmSync(dir, { recursive: true, force: true });
}

module.exports = { acquireLock, createJob, listJobs, removeTree, unlockTree, writeJson };
