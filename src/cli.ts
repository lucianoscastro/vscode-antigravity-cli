import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseModels, type ModelOption } from './models';
import type { RunResult, StreamEvent } from './types';

export interface RunOptions {
  prompt: string;
  cwd: string;
  conversationId?: string;
  model?: string;
  /** Custom agent name from `agy agents`. */
  agent?: string;
  effort?: string;
  mode?: string;
  addDirs?: string[];
  skipPermissions?: boolean;
  sandbox?: boolean;
  timeoutMinutes?: number;
  env?: Record<string, string>;
}

export interface RunHandlers {
  onEvent(event: StreamEvent): void;
  /** stderr text, which is where the CLI reports soft-denied tools. */
  onStderr?(chunk: string): void;
}

export interface RunHandle {
  cancel(): void;
  done: Promise<RunResult | undefined>;
}

/**
 * Resolve the agy binary. Explicit config wins, then PATH, then the default
 * install location the CLI's `agy install` uses.
 */
export function resolveCliPath(configured: string): string {
  if (configured.trim()) return configured.trim();
  const fallback = join(homedir(), '.local', 'bin', 'agy');
  return existsSync(fallback) ? fallback : 'agy';
}

/** True when the failure means the binary is not installed / not on PATH. */
export function isMissingCli(error: unknown): boolean {
  const code = (error as { code?: unknown })?.code;
  return code === 'ENOENT' || code === 'EACCES';
}

export function buildArgs(o: RunOptions): string[] {
  const args = ['-p', o.prompt, '--output-format', 'stream-json'];
  if (o.conversationId) args.push('--conversation', o.conversationId);
  if (o.model) args.push('--model', o.model);
  if (o.agent) args.push('--agent', o.agent);
  if (o.effort) args.push('--effort', o.effort);
  if (o.mode) args.push('--mode', o.mode);
  if (o.sandbox) args.push('--sandbox');
  if (o.skipPermissions) args.push('--dangerously-skip-permissions');
  if (o.timeoutMinutes) args.push('--print-timeout', `${o.timeoutMinutes}m`);
  for (const dir of o.addDirs ?? []) args.push('--add-dir', dir);
  return args;
}

/**
 * Split a byte stream into NDJSON events. Returns a feed function; the CLI
 * writes one JSON object per line, but a chunk can split a line anywhere.
 */
export function createNdjsonParser(onEvent: (e: StreamEvent) => void, onBadLine?: (line: string) => void) {
  let buffer = '';
  return {
    feed(chunk: string): void {
      buffer += chunk;
      let nl: number;
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        try {
          onEvent(JSON.parse(line) as StreamEvent);
        } catch {
          onBadLine?.(line);
        }
      }
    },
    flush(): void {
      const line = buffer.trim();
      buffer = '';
      if (!line) return;
      try {
        onEvent(JSON.parse(line) as StreamEvent);
      } catch {
        onBadLine?.(line);
      }
    },
  };
}

/**
 * Available models with their display labels. Uses spawn rather than execFile
 * because the CLI hangs on an open stdin pipe, and execFile cannot close it.
 */
export function listModels(cliPath: string, timeoutMs = 30_000): Promise<ModelOption[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(cliPath, ['models'], { stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`\`${cliPath} models\` timed out`));
    }, timeoutMs);

    let stdout = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (c: string) => (stdout += c));
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(`\`${cliPath} models\` exited with ${code}`));
      resolve(parseModels(stdout));
    });
  });
}

export function run(cliPath: string, options: RunOptions, handlers: RunHandlers): RunHandle {
  let result: RunResult | undefined;
  let child: ChildProcess;

  const parser = createNdjsonParser(
    (event) => {
      if (event.event === 'result') result = event.result;
      handlers.onEvent(event);
    },
    // The CLI prints its soft-deny notice as plain text on stdout, not JSON.
    (line) => handlers.onStderr?.(line + '\n'),
  );

  const done = new Promise<RunResult | undefined>((resolve, reject) => {
    child = spawn(cliPath, buildArgs(options), {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      // The CLI blocks waiting on an open stdin pipe. We never write to it.
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (c: string) => parser.feed(c));
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (c: string) => handlers.onStderr?.(c));

    child.on('error', reject);
    child.on('close', () => {
      parser.flush();
      resolve(result);
    });
  });

  return {
    cancel: () => child?.kill('SIGTERM'),
    done,
  };
}
