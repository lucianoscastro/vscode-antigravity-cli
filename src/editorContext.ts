import * as vscode from 'vscode';

/** `path#L10-20` for a selection, `path` when the cursor is just placed. */
export function selectionReference(editor: vscode.TextEditor): string {
  const relative = vscode.workspace.asRelativePath(editor.document.uri);
  const { start, end } = editor.selection;
  if (editor.selection.isEmpty) return `@${relative}`;
  if (start.line === end.line) return `@${relative}#L${start.line + 1}`;
  return `@${relative}#L${start.line + 1}-${end.line + 1}`;
}

export interface EditorContext {
  reference?: string;
  selectedText?: string;
  diagnostics?: string;
}

const SEVERITY: Record<number, string> = {
  [vscode.DiagnosticSeverity.Error]: 'error',
  [vscode.DiagnosticSeverity.Warning]: 'warning',
};

/** Errors and warnings for a file, formatted one per line. Hints are noise here. */
export function diagnosticsFor(uri: vscode.Uri): string | undefined {
  const relevant = vscode.languages
    .getDiagnostics(uri)
    .filter((d) => d.severity in SEVERITY)
    .slice(0, 20);
  if (relevant.length === 0) return undefined;

  const relative = vscode.workspace.asRelativePath(uri);
  return relevant
    .map((d) => `${relative}:${d.range.start.line + 1} ${SEVERITY[d.severity]}: ${d.message}`)
    .join('\n');
}

export function currentContext(includeDiagnostics: boolean): EditorContext {
  const editor = vscode.window.activeTextEditor;
  if (!editor) return {};
  return {
    reference: selectionReference(editor),
    selectedText: editor.selection.isEmpty ? undefined : editor.document.getText(editor.selection),
    diagnostics: includeDiagnostics ? diagnosticsFor(editor.document.uri) : undefined,
  };
}

/**
 * Prepend editor context to the user's message. The CLI reads files itself, so
 * a reference is usually enough; selected text is inlined because the agent
 * cannot see what is highlighted.
 */
export function composePrompt(message: string, context: EditorContext): string {
  const parts: string[] = [];
  if (context.reference) parts.push(`Active file: ${context.reference}`);
  if (context.selectedText) {
    parts.push(`Selected text:\n\`\`\`\n${context.selectedText}\n\`\`\``);
  }
  if (context.diagnostics) parts.push(`Diagnostics:\n${context.diagnostics}`);
  if (parts.length === 0) return message;
  return `${parts.join('\n\n')}\n\n---\n\n${message}`;
}
