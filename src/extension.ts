import * as vscode from 'vscode';
import { ApprovalServer, newToken } from './approval';
import { authStatus, GEMINI_DIR, initialsFor } from './auth';
import { ProposedContentProvider, reviewEdit } from './diffReview';
import { disableEditReview, enableEditReview, isEnabled, syncEditReview } from './hooksConfig';
import { ChatController, type AccountView } from './chatController';
import { quotaSummary } from './menuData';
import { ChatViewProvider, insertIntoComposer, wireWebview } from './chatView';
import { resolveCliPath } from './cli';
import { selectionReference } from './editorContext';
import { listAllowRules, removeAllowRule, SETTINGS_PATH } from './permissions';
import { relativeTime, SessionStore } from './sessions';
import { SessionTreeProvider } from './sessionsView';

/** Set when the user signs out of the extension without touching credentials. */
const DISCONNECTED_KEY = 'agy.disconnected';

export function activate(context: vscode.ExtensionContext): void {
  const log = vscode.window.createOutputChannel('Antigravity');
  const store = new SessionStore(context.workspaceState);
  const disposables = context.subscriptions;

  /** Account state as the UI sees it: disk credentials plus the local opt-out. */
  let cachedCredits: string | undefined;
  const accountView = (): AccountView => {
    const status = authStatus();
    const disconnected = context.globalState.get(DISCONNECTED_KEY, false);
    return {
      active: status.signedIn && !disconnected,
      disconnected: disconnected && status.signedIn,
      name: status.profile?.name,
      email: status.account ?? status.profile?.email,
      picture: status.profile?.picture,
      initials: initialsFor(status.profile),
      credits: cachedCredits,
    };
  };

  const controller = new ChatController(store, log, accountView, store.all()[0]);

  disposables.push(log);
  disposables.push(
    vscode.window.registerWebviewViewProvider(
      'agy.chatView',
      new ChatViewProvider(controller, context.extensionUri, disposables),
      { webviewOptions: { retainContextWhenHidden: true } },
    ),
  );

  const sessionsTree = new SessionTreeProvider(store, () => controller.activeId);
  disposables.push(vscode.window.registerTreeDataProvider('agy.sessionsView', sessionsTree));
  disposables.push(controller.onChange(() => sessionsTree.refresh()));

  const command = (id: string, handler: (...args: never[]) => unknown) =>
    disposables.push(vscode.commands.registerCommand(id, handler));

  command('agy.resumeSession', async (id: string) => {
    const session = store.get(id);
    if (!session) return;
    controller.resume(session);
    await vscode.commands.executeCommand('agy.chatView.focus');
  });

  command('agy.renameSession', async (target?: { session?: { id: string; title: string } } | { id: string; title?: string } | string) => {
    let session: { id: string; title: string } | undefined;
    if (typeof target === 'string') {
      session = store.get(target);
    } else if (target && 'session' in target && target.session) {
      session = target.session;
    } else if (target && 'id' in target && typeof target.id === 'string') {
      session = store.get(target.id) ?? { id: target.id, title: target.title ?? 'Conversation' };
    } else {
      const sessions = store.history();
      if (sessions.length === 0) {
        void vscode.window.showInformationMessage('No conversations to rename.');
        return;
      }
      const picked = await vscode.window.showQuickPick(
        sessions.map((s) => ({
          label: `$(comment) ${s.title}`,
          description: relativeTime(s.updatedAt),
          detail: `${s.messages.filter((m) => m.role === 'user').length} messages · ${s.cwd}`,
          session: s,
        })),
        { placeHolder: 'Select a conversation to rename', matchOnDetail: true },
      );
      if (!picked) return;
      session = picked.session;
    }
    if (!session) return;
    const title = await vscode.window.showInputBox({
      prompt: 'Rename conversation',
      value: session.title,
    });
    if (title?.trim()) {
      await store.rename(session.id, title.trim());
      sessionsTree.refresh();
    }
  });

  command('agy.deleteSession', async (target?: { session?: { id: string; title: string } } | { id: string; title?: string } | string) => {
    let session: { id: string; title: string } | undefined;
    if (typeof target === 'string') {
      session = store.get(target);
    } else if (target && 'session' in target && target.session) {
      session = target.session;
    } else if (target && 'id' in target && typeof target.id === 'string') {
      session = store.get(target.id) ?? { id: target.id, title: target.title ?? 'Conversation' };
    } else {
      const sessions = store.history();
      if (sessions.length === 0) {
        void vscode.window.showInformationMessage('No conversations to delete.');
        return;
      }
      const picked = await vscode.window.showQuickPick(
        sessions.map((s) => ({
          label: `$(comment) ${s.title}`,
          description: relativeTime(s.updatedAt),
          detail: `${s.messages.filter((m) => m.role === 'user').length} messages · ${s.cwd}`,
          session: s,
        })),
        { placeHolder: 'Select a conversation to delete', matchOnDetail: true },
      );
      if (!picked) return;
      session = picked.session;
    }
    if (!session) return;
    const confirm = await vscode.window.showWarningMessage(
      `Delete "${session.title}"?`,
      { modal: true, detail: 'The conversation is removed from this list. Files it changed are not affected.' },
      'Delete',
    );
    if (confirm !== 'Delete') return;
    await controller.forget(session.id);
    sessionsTree.refresh();
  });

  command('agy.openSidebar', () => vscode.commands.executeCommand('agy.chatView.focus'));
  command('agy.focus', () => vscode.commands.executeCommand('agy.chatView.focus'));
  command('agy.newConversation', () => {
    controller.newConversation();
    return vscode.commands.executeCommand('agy.chatView.focus');
  });
  command('agy.stop', () => controller.stop());
  command('agy.showLogs', () => log.show());

  // --- account ------------------------------------------------------------

  const accountItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  accountItem.command = 'agy.showAccount';
  disposables.push(accountItem);

  const refreshAccount = () => {
    // A missing binary is not a sign-in problem; saying "sign in" would send
    // the user down the wrong path entirely.
    if (controller.isCliMissing) {
      accountItem.text = '$(error) Antigravity: CLI not found';
      accountItem.tooltip = 'The `agy` binary was not found. Click for setup help.';
      accountItem.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
      accountItem.command = 'agy.cliSetupHelp';
      void vscode.commands.executeCommand('setContext', 'agy:signedIn', false);
      accountItem.show();
      controller.accountChanged();
      return;
    }

    accountItem.command = 'agy.showAccount';
    const view = accountView();
    accountItem.text = view.active
      ? `$(account) ${view.name ?? view.email ?? 'Antigravity'}`
      : view.disconnected
        ? '$(debug-disconnect) Antigravity: disconnected'
        : '$(warning) Antigravity: sign in';
    accountItem.tooltip = view.active
      ? `Antigravity is signed in as ${view.email ?? 'a Google account'}.`
      : view.disconnected
        ? 'Disconnected in VS Code. The CLI is still signed in.'
        : 'Antigravity is not signed in. Click to sign in.';
    accountItem.backgroundColor = view.active
      ? undefined
      : new vscode.ThemeColor('statusBarItem.warningBackground');
    void vscode.commands.executeCommand('setContext', 'agy:signedIn', view.active);
    accountItem.show();
    controller.accountChanged();
  };
  refreshAccount();

  // Credentials are written by the CLI, outside the workspace.
  const credentialsWatcher = vscode.workspace.createFileSystemWatcher(
    new vscode.RelativePattern(vscode.Uri.file(GEMINI_DIR), '*.json'),
  );
  disposables.push(credentialsWatcher);
  for (const event of [credentialsWatcher.onDidChange, credentialsWatcher.onDidCreate, credentialsWatcher.onDidDelete]) {
    disposables.push(event(refreshAccount));
  }

  const signIn = () => {
    // Reconnecting is enough when the CLI still holds valid credentials.
    if (context.globalState.get(DISCONNECTED_KEY, false) && authStatus().signedIn) {
      void context.globalState.update(DISCONNECTED_KEY, false).then(refreshAccount);
      void vscode.window.showInformationMessage('Reconnected to Antigravity.');
      return;
    }

    // The OAuth flow is interactive and lives in the CLI, so hand it the terminal.
    const cliPath = resolveCliPath(vscode.workspace.getConfiguration('agy').get('executablePath', ''));
    const terminal = vscode.window.createTerminal('Antigravity sign-in');
    terminal.show();
    terminal.sendText(cliPath);
    void vscode.window.showInformationMessage(
      'Sign in with Google in the terminal that just opened, then close it.',
    );
  };

  command('agy.cliSetupHelp', async () => {
    const choice = await vscode.window.showErrorMessage(
      'The Antigravity CLI (`agy`) was not found on this machine.',
      { modal: true, detail: 'The extension drives the CLI, so it needs `agy` installed and signed in. '
        + 'Install it from antigravity.google, then reload the window. If it is installed somewhere '
        + 'unusual, set the full path in the `agy.executablePath` setting.' },
      'Open install page',
      'Open settings',
    );
    if (choice === 'Open install page') {
      await vscode.env.openExternal(vscode.Uri.parse('https://antigravity.google/docs/cli'));
    }
    if (choice === 'Open settings') {
      await vscode.commands.executeCommand('workbench.action.openSettings', 'agy.executablePath');
    }
  });

  command('agy.signIn', signIn);

  /** Disconnect this extension only; credentials on disk stay untouched. */
  command('agy.signOut', async () => {
    await context.globalState.update(DISCONNECTED_KEY, true);
    refreshAccount();
    void vscode.window.showInformationMessage(
      'Disconnected from Antigravity in VS Code. The Antigravity IDE and Gemini CLI are unaffected.',
    );
  });

  /**
   * Hand the real logout to the CLI, which owns the credentials. The command is
   * typed into a terminal without a newline so the user presses Enter — the
   * extension never deletes credentials that other tools share.
   */
  command('agy.cliLogout', async () => {
    const confirm = await vscode.window.showWarningMessage(
      'Sign out of the Antigravity CLI?',
      {
        modal: true,
        detail:
          'This opens a terminal with `/logout` ready to run in the CLI. It clears the credentials in '
          + '~/.gemini, which the Antigravity IDE and Gemini CLI also use. '
          + 'To disconnect only this extension, use "Sign out of this extension" instead.',
      },
      'Open terminal',
    );
    if (confirm !== 'Open terminal') return;

    const cliPath = resolveCliPath(vscode.workspace.getConfiguration('agy').get('executablePath', ''));
    const terminal = vscode.window.createTerminal('Antigravity sign-out');
    terminal.show();
    terminal.sendText(cliPath);
    terminal.sendText('/logout', false);
  });

  /** Status-bar entry point. The rich menu with the avatar lives in the panel. */
  command('agy.showAccount', async () => {
    const view = accountView();
    if (!view.active) {
      const choice = await vscode.window.showWarningMessage(
        view.disconnected
          ? 'Disconnected from Antigravity in VS Code. The CLI is still signed in.'
          : 'Antigravity is not signed in.',
        view.disconnected ? 'Reconnect' : 'Sign in',
      );
      if (choice) signIn();
      return;
    }

    const picked = await vscode.window.showQuickPick(
      [
        {
          label: `$(account) ${view.name ?? view.email ?? 'Signed in'}`,
          description: view.email,
          detail: view.credits,
          action: 'none',
        },
        { label: '$(comment-discussion) Open chat', action: 'chat' },
        { label: '$(terminal) Open Antigravity CLI', action: 'terminal' },
        { label: '$(debug-disconnect) Sign out of this extension', action: 'signout' },
        { label: '$(sign-out) Sign out of the CLI...', action: 'cliLogout' },
      ],
      { placeHolder: view.email ?? 'Antigravity account' },
    );

    const commands: Record<string, string> = {
      chat: 'agy.openSidebar',
      terminal: 'agy.openTerminal',
      signout: 'agy.signOut',
      cliLogout: 'agy.cliLogout',
    };
    const next = picked && commands[picked.action];
    if (next) await vscode.commands.executeCommand(next);
  });

  // `/usage` costs no quota itself, so fetch once to fill the account menu.
  void (async () => {
    const cliPath = resolveCliPath(vscode.workspace.getConfiguration('agy').get('executablePath', ''));
    cachedCredits = await quotaSummary(cliPath);
    if (cachedCredits) refreshAccount();
  })();

  command('agy.openEditor', () => {
    const panel = vscode.window.createWebviewPanel(
      'agy.chatPanel',
      'Antigravity CLI',
      vscode.ViewColumn.Beside,
      { enableScripts: true, retainContextWhenHidden: true },
    );
    wireWebview(panel.webview, controller, context.extensionUri, disposables);
  });

  command('agy.insertAtMention', async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return;
    const reference = selectionReference(editor);

    await vscode.commands.executeCommand('agy.chatView.focus');
    // The panel may still be resolving, so retry briefly before falling back.
    for (let attempt = 0; attempt < 10; attempt++) {
      if (insertIntoComposer(reference)) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    await vscode.env.clipboard.writeText(reference);
    void vscode.window.showInformationMessage(`Copied ${reference} — paste it into the panel.`);
  });

  // --- edit review (PreToolUse hook) --------------------------------------

  const proposedContent = new ProposedContentProvider();
  disposables.push(
    vscode.workspace.registerTextDocumentContentProvider(ProposedContentProvider.scheme, proposedContent),
  );

  const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  // The token tells the hook this run came from us, so it fails closed. It is
  // handed to the controller only while edit review is on: with the hook
  // uninstalled there is nobody to answer, and a token would deny every edit.
  let approvalToken: string | undefined;
  if (workspaceRoot) {
    approvalToken = newToken();

    const server = new ApprovalServer(
      workspaceRoot,
      approvalToken,
      (payload) => reviewEdit(payload, proposedContent),
      log,
    );
    server.start();
    disposables.push({ dispose: () => server.dispose() });
  }

  const bridgeSource = vscode.Uri.joinPath(context.extensionUri, 'hook', 'bridge.js').fsPath;

  /**
   * The `agy.editReview` setting is the single source of truth; the hook on
   * disk is just its effect. Reconciling on startup also repairs an install
   * whose VS Code path or bridge went stale after an update.
   */
  const reconcileEditReview = (announce = false) => {
    const wanted = vscode.workspace.getConfiguration('agy').get<boolean>('editReview', false);
    try {
      if (wanted) {
        if (isEnabled()) {
          if (syncEditReview(bridgeSource, process.execPath)) {
            log.appendLine('Edit review hook re-pointed at the current VS Code binary.');
          }
        } else {
          const path = enableEditReview(bridgeSource, process.execPath);
          log.appendLine(`Edit review hook installed in ${path}.`);
          if (announce) {
            void vscode.window.showInformationMessage(
              'Edit review is on. Antigravity will ask before writing any file.',
            );
          }
        }
      } else if (disableEditReview()) {
        log.appendLine('Edit review hook removed.');
        if (announce) void vscode.window.showInformationMessage('Edit review is off.');
      }
    } catch (error) {
      void vscode.window.showErrorMessage(`Edit review: ${String(error)}`);
    }
    controller.setApprovalToken(wanted ? approvalToken : undefined);
    void vscode.commands.executeCommand('setContext', 'agy:editReview', wanted);
    controller.accountChanged();
  };
  reconcileEditReview();

  disposables.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('agy.editReview')) reconcileEditReview(true);
    }),
  );

  const setEditReview = (value: boolean) =>
    vscode.workspace.getConfiguration('agy').update('editReview', value, vscode.ConfigurationTarget.Global);

  command('agy.enableEditReview', () => setEditReview(true));
  command('agy.disableEditReview', () => setEditReview(false));
  command('agy.toggleEditReview', () => {
    const current = vscode.workspace.getConfiguration('agy').get<boolean>('editReview', false);
    return setEditReview(!current);
  });
  command('agy.openSettings', () =>
    vscode.commands.executeCommand('workbench.action.openSettings', '@ext:luciano.agy-vscode'));
  command('agy.openWalkthrough', () =>
    vscode.commands.executeCommand(
      'workbench.action.openWalkthrough',
      `${context.extension.id}#agy.setup`,
      false,
    ));

  command('agy.update', async () => {
    const cliPath = resolveCliPath(vscode.workspace.getConfiguration('agy').get('executablePath', ''));
    const terminal = vscode.window.createTerminal('Antigravity update');
    terminal.show();
    terminal.sendText(`${cliPath} update`);
  });

  command('agy.openTerminal', () => {
    const cliPath = resolveCliPath(vscode.workspace.getConfiguration('agy').get('executablePath', ''));
    const terminal = vscode.window.createTerminal('Antigravity');
    terminal.show();
    terminal.sendText(controller.state.session.conversationId
      ? `${cliPath} --conversation ${controller.state.session.conversationId}`
      : cliPath);
  });

  interface HistoryQuickPickItem extends vscode.QuickPickItem {
    sessionId: string;
    sessionTitle: string;
  }

  command('agy.showHistory', async () => {
    const allSessions = store.history();
    if (allSessions.length === 0) {
      void vscode.window.showInformationMessage('No previous Antigravity conversations yet.');
      return;
    }

    const quickPick = vscode.window.createQuickPick<HistoryQuickPickItem>();
    quickPick.placeholder = 'Resume a conversation (or click the trash icon to delete)';
    quickPick.matchOnDetail = true;
    quickPick.matchOnDescription = true;

    const populateItems = () => {
      const currentSessions = store.history();
      if (currentSessions.length === 0) {
        quickPick.items = [];
        quickPick.placeholder = 'No previous conversations';
        return currentSessions;
      }
      quickPick.items = currentSessions.map((s) => {
        const isActive = s.id === controller.activeId;
        const msgCount = s.messages.filter((m) => m.role === 'user').length;
        return {
          label: `${isActive ? '$(comment-discussion)' : '$(comment)'} ${s.title}`,
          description: `${relativeTime(s.updatedAt)}${isActive ? ' (Current)' : ''}`,
          detail: `${msgCount} message${msgCount === 1 ? '' : 's'} · ${s.cwd}`,
          sessionId: s.id,
          sessionTitle: s.title,
          buttons: [
            {
              iconPath: new vscode.ThemeIcon('trash'),
              tooltip: 'Delete conversation',
            },
          ],
        };
      });
      return currentSessions;
    };

    populateItems();

    quickPick.onDidTriggerItemButton(async (e) => {
      const confirm = await vscode.window.showWarningMessage(
        `Delete "${e.item.sessionTitle}"?`,
        { modal: true, detail: 'The conversation is removed from history. Files it changed are not affected.' },
        'Delete',
      );
      if (confirm !== 'Delete') return;

      await controller.forget(e.item.sessionId);
      sessionsTree.refresh();

      const remaining = populateItems();
      if (remaining.length === 0) {
        quickPick.hide();
        void vscode.window.showInformationMessage('All conversations deleted.');
      }
    });

    quickPick.onDidAccept(async () => {
      const selected = quickPick.selectedItems[0];
      if (selected) {
        quickPick.hide();
        const session = store.get(selected.sessionId);
        if (session) controller.resume(session);
        await vscode.commands.executeCommand('agy.chatView.focus');
      }
    });

    quickPick.onDidHide(() => quickPick.dispose());
    quickPick.show();
  });

  command('agy.clearHistory', async () => {
    const count = controller.history().length;
    if (count === 0) return;
    const confirm = await vscode.window.showWarningMessage(
      `Delete ${count} saved Antigravity conversation${count === 1 ? '' : 's'}?`,
      { modal: true },
      'Delete',
    );
    if (confirm === 'Delete') await store.clear();
  });

  command('agy.managePermissions', async () => {
    let rules: string[];
    try {
      rules = listAllowRules();
    } catch (error) {
      void vscode.window.showErrorMessage(String(error));
      return;
    }
    if (rules.length === 0) {
      void vscode.window.showInformationMessage(`No allow rules in ${SETTINGS_PATH}.`);
      return;
    }
    const picked = await vscode.window.showQuickPick(rules, {
      placeHolder: 'Select a rule to revoke (Esc to keep all)',
    });
    if (picked && removeAllowRule(picked)) {
      void vscode.window.showInformationMessage(`Revoked ${picked}.`);
    }
  });
}

export function deactivate(): void {}
