// Tools the model may propose. Every one of them needs the user's approval
// (see agent.js), so this file only has to make each action well-defined and bounded.
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

const OUTPUT_LIMIT = 4000;
const TIMEOUT_MS = 30_000;

// Read a text file, only inside the allowed root folder.
export function makeFileTools({ root }) {
  const inside = p => {
    const full = path.resolve(root, p);
    const rel = path.relative(root, full);
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Path is outside the allowed folder');
    return full;
  };
  return {
    read_file: {
      describe: args => `Read the file "${args.path}"`,
      async run(args) {
        const text = await fs.readFile(inside(String(args.path)), 'utf8');
        return { ok: true, text: text.slice(0, OUTPUT_LIMIT) };
      },
    },
    list_folder: {
      describe: args => {
        const p = String(args.path || '.');
        return p === '.' ? 'List the files in the project folder' : `List the files in the folder "${p}"`;
      },
      async run(args) {
        const entries = await fs.readdir(inside(String(args.path || '.')), { withFileTypes: true });
        const items = entries.slice(0, 200).map(e => (e.isDirectory() ? e.name + '/' : e.name));
        return { ok: true, items, truncated: entries.length > 200 };
      },
    },
  };
}

// Run one PowerShell command on Windows. No shell string concatenation: the command
// is passed as a single argument to powershell.exe, with no profile and no prompts.
export function makePowerShellTool({ runner = runPowerShell } = {}) {
  return {
    run_powershell: {
      check(args) {
        if (typeof args.command !== 'string' || !args.command.trim()) {
          throw new Error('run_powershell needs a "command" argument, for example {"command": "Get-PSDrive C"}');
        }
      },
      describe: args => `Run this PowerShell command:\n${args.command}`,
      async run(args) {
        const command = String(args.command || '').trim();
        if (!command) throw new Error('No command given');
        const result = await runner(command);
        // Make an empty result explicit, so the model can't fill in a made-up answer.
        if (!result.stdout.trim() && !result.stderr.trim()) {
          return { ...result, note: 'The command printed nothing. There is no output to report.' };
        }
        return result;
      },
    },
  };
}

export function runPowerShell(command) {
  return new Promise(resolve => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command],
      { timeout: TIMEOUT_MS, windowsHide: true, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          exitCode: err && typeof err.code === 'number' ? err.code : 0,
          stdout: String(stdout).slice(0, OUTPUT_LIMIT),
          stderr: String(stderr).slice(0, OUTPUT_LIMIT),
        });
      },
    );
  });
}
