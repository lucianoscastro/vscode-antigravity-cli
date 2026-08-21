import { execFile } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { promisify } from 'node:util';
import { basename, dirname, isAbsolute, resolve } from 'node:path';
import type { StepUpdate } from './types';

const execFileAsync = promisify(execFile);

/** Tools that write to disk. Their parameter carries the target path. */
const WRITE_TOOLS = new Set([
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
  'sed_file',
  'notebook_edit',
]);

const PATH_KEYS = ['TargetFile', 'AbsolutePath', 'FilePath', 'Path', 'file_path'];

/**
 * Absolute path a step wrote to, or undefined if the step is not a write.
 *
 * The CLI emits the tool event *after* the write lands, so this is used to
 * know which files to diff, not to snapshot them beforehand.
 */
export function writtenPath(step: StepUpdate, cwd: string): string | undefined {
  if (step.step_type !== 'tool' || !step.tool_name) return undefined;
  if (!WRITE_TOOLS.has(step.tool_name)) return undefined;
  if (step.state === 'ERROR') return undefined;

  const params = step.tool_info?.parameters;
  for (const key of PATH_KEYS) {
    const value = params?.[key];
    if (typeof value === 'string' && value.trim()) {
      const path = value.trim();
      return isAbsolute(path) ? path : resolve(cwd, path);
    }
  }
  return undefined;
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd, timeout: 15_000 });
  return stdout;
}

export async function isGitRepo(cwd: string): Promise<boolean> {
  try {
    return (await git(cwd, ['rev-parse', '--is-inside-work-tree'])).trim() === 'true';
  } catch {
    return false;
  }
}

export type FileStatus = 'modified' | 'untracked' | 'unchanged';

/**
 * How a file differs from HEAD. `untracked` matters because reverting it means
 * deleting a new file rather than restoring an old one.
 */
export async function statusOf(cwd: string, path: string): Promise<FileStatus> {
  try {
    const out = await git(cwd, ['status', '--porcelain', '--', path]);
    const line = out.split('\n').find((l) => l.trim());
    if (!line) return 'unchanged';
    return line.startsWith('??') ? 'untracked' : 'modified';
  } catch {
    return 'unchanged';
  }
}

/** Restore a tracked file to its HEAD state. */
export async function restoreFile(cwd: string, path: string): Promise<void> {
  await git(cwd, ['checkout', '--', path]);
}

/** Paths where an unnoticed write does real damage. */
const SENSITIVE = [
  { test: /(^|\/)\.git(\/|$)/, why: 'writes inside the .git directory' },
  { test: /(^|\/)\.env(\.|$)/, why: 'writes to an environment/secrets file' },
  { test: /(^|\/)node_modules(\/|$)/, why: 'writes inside node_modules' },
  { test: /(^|\/)\.ssh(\/|$)/, why: 'writes inside ~/.ssh' },
  { test: /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/, why: 'rewrites a lockfile' },
];

/**
 * Warning to surface for a target path, if any. Resolves the real path first
 * so a symlink cannot smuggle a write outside the workspace.
 */
export function pathConcern(target: string, workspaces: string[]): string | undefined {
  let resolved = resolve(target);
  try {
    // realpath only works on existing files; a new file resolves its parent.
    resolved = existsSync(resolved) ? realpathSync(resolved) : resolve(realpathSync(dirname(resolved)), basename(resolved));
  } catch {
    // Keep the lexical path when the parent does not exist yet.
  }

  for (const { test, why } of SENSITIVE) {
    if (test.test(resolved)) return `This ${why}.`;
  }

  if (workspaces.length > 0) {
    const inside = workspaces.some((root) => {
      const base = resolve(root);
      return resolved === base || resolved.startsWith(base.endsWith('/') ? base : base + '/');
    });
    if (!inside) return 'This writes outside the workspace.';
  }
  return undefined;
}
