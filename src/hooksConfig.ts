import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { EDIT_TOOLS } from './permissions';

/** Machine-local customization root, so user repositories stay clean. */
export const CONFIG_DIR = join(homedir(), '.gemini', 'config');
export const HOOKS_PATH = join(CONFIG_DIR, 'hooks.json');

/** Our entry in hooks.json. Anything else in the file is left untouched. */
export const HOOK_NAME = 'agy-vscode-approval';

/** Bridge lives at a stable path so hooks.json survives extension updates. */
export const BRIDGE_PATH = join(CONFIG_DIR, 'agy-vscode-bridge.js');

const MATCHER = EDIT_TOOLS.join('|');

/** Seconds the CLI waits for us; the bridge answers before this elapses. */
const HOOK_TIMEOUT_SECONDS = 120;

type Hooks = Record<string, unknown>;

function readHooks(path = HOOKS_PATH): Hooks {
  if (!existsSync(path)) return {};
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Hooks) : {};
  } catch {
    throw new Error(`Could not parse ${path}. Fix or remove it before enabling edit review.`);
  }
}

/**
 * The command the CLI runs. Uses the host VS Code binary as a Node runtime so
 * the hook works even when `node` is not on the shell PATH.
 *
 * The CLI runs this through `sh -c` on Unix and `cmd /c` on Windows, which set
 * environment variables with different syntax.
 */
export function bridgeCommand(
  execPath: string,
  bridgePath = BRIDGE_PATH,
  platform: NodeJS.Platform = process.platform,
): string {
  return platform === 'win32'
    ? `set "ELECTRON_RUN_AS_NODE=1" && "${execPath}" "${bridgePath}"`
    : `ELECTRON_RUN_AS_NODE=1 "${execPath}" "${bridgePath}"`;
}

/** Current entry, so we can tell whether an update changed it. */
function installedEntry(path = HOOKS_PATH): { command?: string; matcher?: string } {
  try {
    const entry = readHooks(path)[HOOK_NAME] as
      | { PreToolUse?: Array<{ matcher?: string; hooks?: Array<{ command?: string }> }> }
      | undefined;
    const group = entry?.PreToolUse?.[0];
    return { command: group?.hooks?.[0]?.command, matcher: group?.matcher };
  } catch {
    return {};
  }
}

/**
 * Keep an existing installation valid after the extension or VS Code updates:
 * the bridge is re-copied, and the command and matcher are rewritten when they
 * no longer match this version. Does nothing when edit review was never
 * enabled.
 */
export function syncEditReview(
  sourceBridge: string,
  execPath: string,
  path = HOOKS_PATH,
  bridgeDest = BRIDGE_PATH,
): boolean {
  if (!isEnabled(path)) return false;
  const installed = installedEntry(path);
  if (installed.command === bridgeCommand(execPath, bridgeDest) && installed.matcher === MATCHER && existsSync(bridgeDest)) {
    // Entry is right, but the bridge itself may be from an older version.
    copyFileSync(sourceBridge, bridgeDest);
    return false;
  }
  enableEditReview(sourceBridge, execPath, path, bridgeDest);
  return true;
}

export function isEnabled(path = HOOKS_PATH): boolean {
  try {
    return HOOK_NAME in readHooks(path);
  } catch {
    return false;
  }
}

/**
 * Install the PreToolUse hook and copy the bridge next to it. Returns the
 * hooks.json path so callers can tell the user what changed.
 */
export function enableEditReview(
  sourceBridge: string,
  execPath: string,
  path = HOOKS_PATH,
  bridgeDest = BRIDGE_PATH,
): string {
  const hooks = readHooks(path);
  mkdirSync(dirname(path), { recursive: true });
  mkdirSync(dirname(bridgeDest), { recursive: true });
  copyFileSync(sourceBridge, bridgeDest);

  hooks[HOOK_NAME] = {
    PreToolUse: [
      {
        matcher: MATCHER,
        hooks: [
          {
            type: 'command',
            command: bridgeCommand(execPath, bridgeDest),
            timeout: HOOK_TIMEOUT_SECONDS,
          },
        ],
      },
    ],
  };

  writeFileSync(path, JSON.stringify(hooks, null, 2) + '\n', 'utf8');
  return path;
}

/** Remove only our entry; an empty file is left as `{}` rather than deleted. */
export function disableEditReview(path = HOOKS_PATH): boolean {
  const hooks = readHooks(path);
  if (!(HOOK_NAME in hooks)) return false;
  delete hooks[HOOK_NAME];
  writeFileSync(path, JSON.stringify(hooks, null, 2) + '\n', 'utf8');
  return true;
}
