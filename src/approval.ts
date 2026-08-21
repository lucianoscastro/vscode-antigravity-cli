import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type Server } from 'node:net';
import { chmodSync, existsSync, mkdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';

/** Env var carrying the approval token to the CLI and its hooks. */
export const TOKEN_ENV = 'AGY_VSCODE_APPROVAL_TOKEN';

/** What the CLI's PreToolUse hook sends us. */
export interface ToolCallPayload {
  toolCall?: { name?: string; args?: Record<string, unknown> };
  conversationId?: string;
  workspacePaths?: string[];
  stepIdx?: number;
}

export interface Decision {
  decision: 'allow' | 'deny';
  reason?: string;
}

/** Private per-user directory; must match socketDir() in hook/bridge.js. */
function socketDir(): string {
  return join(process.env.XDG_RUNTIME_DIR || tmpdir(), 'agy-vscode');
}

export function socketPathFor(workspace: string): string {
  const hash = createHash('sha1').update(workspace).digest('hex').slice(0, 12);
  const name = `approval-${hash}`;
  return process.platform === 'win32'
    ? join('\\\\.\\pipe', `agy-vscode-${name}`)
    : join(socketDir(), `${name}.sock`);
}

export function newToken(): string {
  return randomBytes(24).toString('hex');
}

/** Constant-time compare so a wrong token cannot be guessed by timing. */
export function tokenMatches(expected: string, received: unknown): boolean {
  if (typeof received !== 'string' || received.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(expected), Buffer.from(received));
}

/** Proposed file content carried by each edit tool. */
export function proposedEdit(payload: ToolCallPayload): { path: string; content?: string } | undefined {
  const args = payload.toolCall?.args;
  const target = args?.TargetFile ?? args?.AbsolutePath ?? args?.FilePath;
  if (typeof target !== 'string' || !target.trim()) return undefined;

  // write_to_file carries the whole new file; the replace tools describe an
  // edit we cannot reconstruct, so those fall back to a confirmation.
  const content = args?.CodeContent;
  return { path: target, content: typeof content === 'string' ? content : undefined };
}

/**
 * Listens for edit approvals from the CLI hook. One server per window, named
 * after the workspace, in a 0700 directory with a 0600 socket so other users
 * on the machine cannot answer on your behalf.
 */
export class ApprovalServer {
  private server?: Server;
  /** Serialises reviews: two dialogs at once would race over the same file. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly workspace: string,
    private readonly token: string,
    private readonly onRequest: (payload: ToolCallPayload) => Promise<Decision>,
    private readonly log: vscode.OutputChannel,
  ) {}

  start(): void {
    if (this.server) return;
    const path = socketPathFor(this.workspace);

    try {
      mkdirSync(socketDir(), { recursive: true, mode: 0o700 });
      chmodSync(socketDir(), 0o700);
      // A previous window may have died without cleaning up.
      if (existsSync(path)) unlinkSync(path);
    } catch (error) {
      this.log.appendLine(`Could not prepare approval socket: ${String(error)}`);
    }

    this.server = createServer((socket) => {
      socket.setEncoding('utf8');
      let buffer = '';

      socket.on('data', (chunk: string) => {
        buffer += chunk;
        const newline = buffer.indexOf('\n');
        if (newline === -1) return;
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);

        // Chain onto the queue so reviews are shown one at a time.
        this.queue = this.queue.then(async () => {
          const decision = await this.handle(line);
          socket.write(JSON.stringify(decision) + '\n');
        });
      });

      socket.on('error', () => socket.destroy());
    });

    this.server.on('error', (error) => this.log.appendLine(`Approval server error: ${String(error)}`));
    this.server.listen(path, () => {
      try {
        chmodSync(path, 0o600);
      } catch {
        // Best effort; the 0700 directory is the real guard.
      }
      this.log.appendLine(`Approval server listening on ${path}`);
    });
  }

  private async handle(line: string): Promise<Decision> {
    let request: { token?: unknown; payload?: ToolCallPayload };
    try {
      request = JSON.parse(line) as typeof request;
    } catch {
      return { decision: 'deny', reason: 'Malformed approval request.' };
    }

    if (!tokenMatches(this.token, request.token)) {
      this.log.appendLine('Rejected an approval request with an invalid token.');
      return { decision: 'deny', reason: 'Unauthorised approval request.' };
    }

    try {
      return await this.onRequest(request.payload ?? {});
    } catch (error) {
      this.log.appendLine(`Approval request failed: ${String(error)}`);
      return { decision: 'deny', reason: 'The review dialog failed.' };
    }
  }

  dispose(): void {
    this.server?.close();
    this.server = undefined;
    try {
      const path = socketPathFor(this.workspace);
      if (existsSync(path)) unlinkSync(path);
    } catch {
      // Nothing useful to do at shutdown.
    }
  }
}
