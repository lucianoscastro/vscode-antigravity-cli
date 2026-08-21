import { isAbsolute } from 'node:path';
import * as vscode from 'vscode';
import { isGitRepo, restoreFile, statusOf } from './changes';
import type { ChatController } from './chatController';

/** Messages the webview sends to the extension. */
type Inbound =
  | { type: 'ready' }
  | { type: 'send'; text: string }
  | { type: 'stop' }
  | { type: 'new' }
  | { type: 'approve'; rule: string }
  | { type: 'config'; key: string; value: string }
  | { type: 'searchFiles'; query: string }
  | { type: 'openFile'; path: string }
  | { type: 'diffFile'; path: string }
  | { type: 'revertFile'; path: string }
  | { type: 'dictationUnavailable'; reason: string }
  | { type: 'account'; action: 'cli' | 'signout' | 'cliLogout' | 'signin' | 'toggleReview' | 'settings' }
  | { type: 'openExternal'; url: string }
  | { type: 'insert'; text: string };

/** Cap on the @-mention list; the picker only shows a handful at a time. */
const FILE_RESULTS = 40;

async function searchFiles(query: string): Promise<string[]> {
  const pattern = query.trim() ? `**/*${query.trim()}*` : '**/*';
  const files = await vscode.workspace.findFiles(pattern, '**/{node_modules,.git,dist,out}/**', FILE_RESULTS);
  return files.map((uri) => vscode.workspace.asRelativePath(uri)).sort((a, b) => a.length - b.length);
}

/**
 * Show what the agent changed. The CLI writes files directly, so the diff is
 * against the git baseline; without git there is nothing to compare to and we
 * just open the file.
 */
async function showDiff(uri: vscode.Uri, cwd: string): Promise<void> {
  const status = (await isGitRepo(cwd)) ? await statusOf(cwd, uri.fsPath) : 'unchanged';

  if (status === 'modified') {
    // The built-in git extension registers this command for HEAD-vs-worktree.
    try {
      await vscode.commands.executeCommand('git.openChange', uri);
      return;
    } catch {
      // Fall through to opening the file.
    }
  }
  if (status === 'untracked') {
    void vscode.window.showInformationMessage(
      `${vscode.workspace.asRelativePath(uri)} is a new file — nothing to compare against.`,
    );
  }
  await vscode.window.showTextDocument(uri);
}

async function revert(uri: vscode.Uri, cwd: string): Promise<void> {
  const relative = vscode.workspace.asRelativePath(uri);

  if (!(await isGitRepo(cwd))) {
    void vscode.window.showWarningMessage(
      `Cannot revert ${relative}: this workspace is not a git repository, so there is no baseline to restore.`,
    );
    return;
  }

  const status = await statusOf(cwd, uri.fsPath);
  if (status === 'unchanged') {
    void vscode.window.showInformationMessage(`${relative} already matches HEAD.`);
    return;
  }

  // Reverting an untracked file means deleting it, so say so explicitly.
  const detail = status === 'untracked'
    ? `${relative} is a new file. Reverting deletes it.`
    : `${relative} will be restored to its last committed state. Uncommitted edits of your own in this file are lost too.`;

  const confirm = await vscode.window.showWarningMessage(
    'Revert this file?', { modal: true, detail }, 'Revert',
  );
  if (confirm !== 'Revert') return;

  try {
    if (status === 'untracked') await vscode.workspace.fs.delete(uri, { useTrash: true });
    else await restoreFile(cwd, uri.fsPath);
    void vscode.window.showInformationMessage(`Reverted ${relative}.`);
  } catch (error) {
    void vscode.window.showErrorMessage(`Could not revert ${relative}: ${String(error)}`);
  }
}

const SPEECH_EXTENSION = 'ms-vscode.vscode-speech';

/**
 * Explain why dictation failed and offer the one alternative that works.
 * Electron omits the Google API key the Web Speech recogniser calls out to,
 * so `network` is the common failure even though the API object exists.
 */
async function offerDictationFallback(reason: string): Promise<void> {
  const installed = vscode.extensions.getExtension(SPEECH_EXTENSION) !== undefined;

  const detail = reason === 'network'
    ? 'The browser speech recogniser is not available inside VS Code (Electron does not ship the key it needs).'
    : `Speech recognition failed: ${reason}.`;

  if (installed) {
    void vscode.window.showWarningMessage(
      `${detail} Use VS Code's own dictation (Ctrl+Alt+V) in an editor and paste the text here.`,
    );
    return;
  }

  const choice = await vscode.window.showWarningMessage(
    `${detail} The VS Code Speech extension adds offline dictation you can use in an editor.`,
    'Install VS Code Speech',
  );
  if (choice) {
    await vscode.commands.executeCommand('workbench.extensions.search', `@id:${SPEECH_EXTENSION}`);
  }
}

/** Open a file the agent mentioned; absolute paths win, otherwise search. */
async function openFile(path: string): Promise<void> {
  if (isAbsolute(path)) {
    try {
      await vscode.window.showTextDocument(vscode.Uri.file(path));
      return;
    } catch {
      // Fall through: the path may be stale.
    }
  }
  const [file] = await vscode.workspace.findFiles(path.replace(/^\.\//, ''), undefined, 1);
  if (file) await vscode.window.showTextDocument(file);
  else void vscode.window.showWarningMessage(`Could not open ${path}.`);
}

/** Webviews that are live, so commands can push text into the input. */
const liveWebviews = new Set<vscode.Webview>();

/** Insert text (an @-mention) into the composer of every open panel. */
export function insertIntoComposer(text: string): boolean {
  let delivered = false;
  for (const webview of liveWebviews) {
    void webview.postMessage({ type: 'insert', text });
    delivered = true;
  }
  return delivered;
}

export function wireWebview(
  webview: vscode.Webview,
  controller: ChatController,
  extensionUri: vscode.Uri,
  disposables: vscode.Disposable[],
): void {
  liveWebviews.add(webview);
  disposables.push({ dispose: () => liveWebviews.delete(webview) });
  webview.options = {
    enableScripts: true,
    localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'media')],
  };
  webview.html = html(webview, extensionUri);

  const push = () => void webview.postMessage({ type: 'render', ...controller.state });
  disposables.push(controller.onChange(push));

  disposables.push(
    webview.onDidReceiveMessage(async (message: Inbound) => {
      switch (message.type) {
        case 'ready':
          push();
          await controller.loadMenus();
          push();
          break;
        case 'send':
          await controller.send(message.text);
          break;
        case 'stop':
          controller.stop();
          break;
        case 'new':
          controller.newConversation();
          break;
        case 'approve':
          await controller.approve(message.rule);
          break;
        case 'config':
          await vscode.workspace
            .getConfiguration('agy')
            .update(message.key, message.value, vscode.ConfigurationTarget.Global);
          push();
          break;
        case 'searchFiles':
          void webview.postMessage({ type: 'files', items: await searchFiles(message.query) });
          break;
        case 'openFile':
          await openFile(message.path);
          break;
        case 'openExternal':
          await vscode.env.openExternal(vscode.Uri.parse(message.url));
          break;
        case 'diffFile':
          await showDiff(vscode.Uri.file(message.path), controller.state.session.cwd);
          break;
        case 'revertFile':
          await revert(vscode.Uri.file(message.path), controller.state.session.cwd);
          break;
        case 'dictationUnavailable':
          await offerDictationFallback(message.reason);
          break;
        case 'account':
          await vscode.commands.executeCommand({
            cli: 'agy.openTerminal',
            signout: 'agy.signOut',
            cliLogout: 'agy.cliLogout',
            signin: 'agy.signIn',
            toggleReview: 'agy.toggleEditReview',
            settings: 'agy.openSettings',
          }[message.action]);
          break;
      }
    }),
  );
}

export class ChatViewProvider implements vscode.WebviewViewProvider {
  constructor(
    private readonly controller: ChatController,
    private readonly extensionUri: vscode.Uri,
    private readonly disposables: vscode.Disposable[],
  ) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    wireWebview(view.webview, this.controller, this.extensionUri, this.disposables);
  }
}

function html(webview: vscode.Webview, extensionUri: vscode.Uri): string {
  const asset = (name: string) =>
    webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', name));
  const nonce = String(Math.random()).slice(2);

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}'; img-src ${webview.cspSource} https: data:;">
<link rel="stylesheet" href="${asset('main.css')}">
</head>
<body>
  <div id="shell">
    <div id="account-bar">
      <button id="account-button" title="Account">
        <span id="avatar"></span>
        <span id="account-label"></span>
        <span class="chevron">&#9662;</span>
      </button>
    </div>

    <div id="account-menu" hidden>
      <div id="account-card">
        <span id="avatar-big"></span>
        <div id="account-id">
          <strong id="account-name"></strong>
          <span id="account-email"></span>
        </div>
      </div>
      <div id="account-credits"></div>
      <button id="account-signin" class="account-action" data-action="signin" hidden>Sign in with Google</button>
      <button class="account-action toggle" data-action="toggleReview">
        <span>Review edits before applying</span>
        <span id="review-state" class="pill">Off</span>
      </button>
      <button class="account-action" data-action="settings">All settings...</button>
      <button class="account-action" data-action="cli">Open Antigravity CLI</button>
      <button class="account-action" data-action="signout">Sign out of this extension</button>
      <button class="account-action danger" data-action="cliLogout">Sign out of the CLI...</button>
    </div>

    <div id="scroll">
      <h1 id="title">Antigravity CLI</h1>
      <div id="messages"></div>
    </div>

    <div id="composer">
      <div id="menu" hidden>
        <div id="menu-title"></div>
        <div id="menu-list"></div>
      </div>

      <div id="box">
        <div id="input" contenteditable="true" role="textbox" aria-multiline="true"
             data-placeholder="Ask anything, @ to mention, / for actions"></div>
        <div id="bar">
          <button id="plus" title="Add context">+</button>
          <button id="model-button" title="Select Model (Ctrl+/)">
            <span id="model-label">Model</span>
            <span class="chevron">&#9662;</span>
          </button>
          <span id="spacer"></span>
          <span id="status"></span>
          <button id="mic" title="Dictate" aria-label="Dictate">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor"
                 stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="9" y="2" width="6" height="11" rx="3"/>
              <path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>
            </svg>
          </button>
          <button id="stop" hidden title="Stop" aria-label="Stop">
            <svg viewBox="0 0 24 24" width="11" height="11" fill="currentColor" aria-hidden="true">
              <rect x="4" y="4" width="16" height="16" rx="3"/>
            </svg>
          </button>
          <button id="send" title="Send" aria-label="Send" disabled>
            <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor"
                 stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M12 19.5V5M5.5 11.5 12 5l6.5 6.5"/>
            </svg>
          </button>
        </div>
      </div>
    </div>
  </div>
  <script nonce="${nonce}" src="${asset('markdown.js')}"></script>
  <script nonce="${nonce}" src="${asset('main.js')}"></script>
</body>
</html>`;
}
