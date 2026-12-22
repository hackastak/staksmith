/**
 * Run a command in its own process group, and kill the whole group when the
 * command ends or this process is told to stop. Without this, a background
 * process started by a check would outlive it.
 *
 * Usage: node supervise.js <command> [args...]
 */

const { spawn } = require('child_process');

const [command, ...args] = process.argv.slice(2);
const child = spawn(command, args, { stdio: 'inherit', detached: true });

function finish(code) {
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    // Nothing was left to kill, or the command never started.
  }
  process.exit(code);
}

// The group doesn't get the terminal's Ctrl-C, so pass on every way of stopping.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => finish(1));
child.on('error', error => {
  console.error(error.message);
  finish(127);
});
child.on('exit', code => finish(code ?? 1));
