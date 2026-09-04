import { readFileSync, existsSync } from 'node:fs';
import * as vscode from 'vscode';
import { proposedEdit, type Decision, type ToolCallPayload } from './approval';
import { pathConcern } from './changes';

/** Serves the agent's proposed file content to the diff editor. */
export class ProposedContentProvider implements vscode.TextDocumentContentProvider {
  static readonly scheme = 'agy-proposed';
  private readonly contents = new Map<string, string>();
  private readonly emitter = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.emitter.event;

  set(uri: vscode.Uri, content: string): void {
    this.contents.set(uri.toString(), content);
    this.emitter.fire(uri);
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.contents.get(uri.toString()) ?? '';
  }
}

function proposedUri(target: string): vscode.Uri {
  return vscode.Uri.parse(`${ProposedContentProvider.scheme}:${target}`);
}

/**
 * Show the agent's edit and wait for a verdict.
 *
 * The CLI blocks on our answer, so every path must resolve: closing the dialog
 * counts as a rejection rather than leaving the agent hanging until timeout.
 */
export async function reviewEdit(
  payload: ToolCallPayload,
  provider: ProposedContentProvider,
): Promise<Decision> {
  const toolName = payload.toolCall?.name ?? 'edit';
  const edit = proposedEdit(payload);
  // An edit tool whose target we cannot read still writes to disk. Applying it
  // unseen would defeat the review, so ask before letting it through.
  if (!edit) return confirmBlind(toolName);

  const uri = vscode.Uri.file(edit.path);
  const relative = vscode.workspace.asRelativePath(uri);
  const exists = existsSync(edit.path);

  const guard = pathConcern(edit.path, payload.workspacePaths ?? []);
  // Losing unsaved work is worse than a rejected edit, so say so up front.
  const dirty = vscode.workspace.textDocuments.some(
    (doc) => doc.uri.fsPath === edit.path && doc.isDirty,
  );

  if (edit.content !== undefined) {
    // Full new content: show a real side-by-side diff.
    const original = exists ? vscode.Uri.file(edit.path) : proposedUri(`${edit.path}.empty`);
    if (!exists) provider.set(original, '');

    const target = proposedUri(edit.path);
    provider.set(target, edit.content);

    await vscode.commands.executeCommand(
      'vscode.diff',
      original,
      target,
      `${relative} — proposed by Antigravity`,
      { preview: true },
    );
  } else {
    // Replace tools describe an edit we cannot reconstruct; open the file so
    // the user at least sees what is about to change.
    if (exists) await vscode.window.showTextDocument(uri, { preview: true });
  }

  const notes = [
    edit.content !== undefined
      ? `${toolName} on ${relative}. The diff is open for review.`
      : `${toolName} on ${relative}. Content preview is not available for this tool.`,
    guard ? `⚠ ${guard}` : '',
    dirty ? '⚠ This file has unsaved changes in the editor that would be overwritten.' : '',
  ].filter(Boolean);

  const choice = await vscode.window.showWarningMessage(
    guard || dirty ? 'Apply this edit? Review the warnings.' : 'Apply this edit?',
    { modal: true, detail: notes.join('\n\n') },
    'Apply',
    'Reject',
  );

  return choice === 'Apply'
    ? { decision: 'allow' }
    : { decision: 'deny', reason: 'The user rejected the edit in VS Code.' };
}

/** An edit tool we cannot preview: name it and let the user decide. */
async function confirmBlind(toolName: string): Promise<Decision> {
  const choice = await vscode.window.showWarningMessage(
    'Apply this edit?',
    { modal: true, detail: `${toolName} is about to write, and its target could not be read from the tool call.` },
    'Apply',
    'Reject',
  );
  return choice === 'Apply'
    ? { decision: 'allow' }
    : { decision: 'deny', reason: 'The user rejected the edit in VS Code.' };
}

/** Current file content, used to tell no-op edits apart. */
export function currentContent(path: string): string | undefined {
  try {
    return existsSync(path) ? readFileSync(path, 'utf8') : undefined;
  } catch {
    return undefined;
  }
}
