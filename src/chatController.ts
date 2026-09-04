import * as vscode from 'vscode';
import { isMissingCli, listModels, resolveCliPath, run, type RunHandle } from './cli';
import { loadMenuItems, type MenuItem } from './menuData';
import type { ModelOption } from './models';
import { composePrompt, currentContext } from './editorContext';
import { TOKEN_ENV } from './approval';
import { writtenPath } from './changes';
import { addAllowRule } from './permissions';
import { applyStepUpdate, describeUsage, lastToolOfRun, resultStatusMessage } from './transcript';
import { newSession, titleFrom, type ChatMessage, type Session, type SessionStore } from './sessions';
import type { StreamEvent } from './types';

export interface AccountView {
  /** Usable right now: credentials on disk and not disconnected here. */
  active: boolean;
  /** Credentials exist, but the user disconnected this extension. */
  disconnected: boolean;
  name?: string;
  email?: string;
  picture?: string;
  initials: string;
  /** e.g. "12 credits remaining"; absent until the CLI answers. */
  credits?: string;
}

export interface ViewState {
  session: Session;
  running: boolean;
  account: AccountView;
  models: ModelOption[];
  menuItems: MenuItem[];
  workspaceName: string;
  /** Model actually used: the configured one, or the first the CLI lists. */
  selectedModel: string;
  config: {
    model: string;
    effort: string;
    mode: string;
    permissionMode: string;
    useCtrlEnterToSend: boolean;
    editReview: boolean;
  };
}

/** Owns one conversation: runs the CLI, turns its events into chat messages. */
export class ChatController {
  private session: Session;
  private handle?: RunHandle;
  private lastPrompt?: string;
  private models: ModelOption[] = [];
  private menuItems: MenuItem[] = [];
  /** Distinguishes steps of one run from the next; step_index restarts per run. */
  private runId = 0;
  /** Files written during the run currently in flight. */
  private runWrites: string[] = [];
  /** Passed to the CLI so its PreToolUse hook can reach us and fail closed. */
  private approvalToken?: string;
  /** Set when the agy binary could not be found at all. */
  private cliMissing = false;
  private readonly onChangeEmitter = new vscode.EventEmitter<void>();
  readonly onChange = this.onChangeEmitter.event;

  constructor(
    private readonly store: SessionStore,
    private readonly log: vscode.OutputChannel,
    private readonly account: () => AccountView,
    session?: Session,
  ) {
    this.session = session ?? newSession(defaultCwd());
  }

  /** Undefined while edit review is off, which keeps the hook fail-open. */
  setApprovalToken(token: string | undefined): void {
    this.approvalToken = token;
  }

  /** Re-render after the account changed (sign in, sign out, token refresh). */
  accountChanged(): void {
    this.onChangeEmitter.fire();
  }

  get state(): ViewState {
    const config = vscode.workspace.getConfiguration('agy');
    return {
      session: this.session,
      running: this.handle !== undefined,
      account: this.account(),
      models: this.models,
      menuItems: this.menuItems,
      workspaceName: vscode.workspace.workspaceFolders?.[0]?.name ?? 'Antigravity CLI',
      selectedModel: this.effectiveModel(),
      config: {
        model: config.get('model', ''),
        effort: config.get('effort', ''),
        mode: config.get('mode', ''),
        permissionMode: config.get('permissionMode', 'approve'),
        useCtrlEnterToSend: config.get('useCtrlEnterToSend', false),
        editReview: config.get('editReview', false),
      },
    };
  }

  /**
   * The model to run with. Falls back to the first entry the CLI lists so the
   * picker always shows what will actually be used.
   */
  private effectiveModel(): string {
    const configured = vscode.workspace.getConfiguration('agy').get<string>('model', '');
    return configured || this.models[0]?.id || '';
  }

  private changed(): void {
    void this.store.save(this.session);
    this.onChangeEmitter.fire();
  }

  private append(message: ChatMessage): void {
    this.session.messages.push(message);
    this.changed();
  }

  /** Model list and `/` menu contents. Both are read-only CLI queries. */
  async loadMenus(): Promise<void> {
    if (this.models.length > 0 && this.menuItems.length > 0) return;
    const cliPath = resolveCliPath(vscode.workspace.getConfiguration('agy').get('executablePath', ''));

    const [models, items] = await Promise.allSettled([
      listModels(cliPath),
      loadMenuItems(cliPath),
    ]);

    if (models.status === 'fulfilled') {
      this.models = models.value;
      this.cliMissing = false;
    } else {
      this.cliMissing = isMissingCli(models.reason);
      this.log.appendLine(`Could not list models: ${String(models.reason)}`);
    }

    if (items.status === 'fulfilled') this.menuItems = items.value;
    else this.log.appendLine(`Could not list commands: ${String(items.reason)}`);

    this.onChangeEmitter.fire();
  }

  /** Start a fresh conversation, keeping the current one in history. */
  newConversation(): void {
    this.stop();
    if (this.session.messages.length === 0) return; // already blank
    this.session = newSession(defaultCwd());
    this.changed();
  }

  resume(session: Session): void {
    this.stop();
    this.session = session;
    this.changed();
  }

  history(): Session[] {
    return this.store.history().filter((s) => s.id !== this.session.id);
  }

  get activeId(): string {
    return this.session.id;
  }

  /** True once we know the binary is not installed. */
  get isCliMissing(): boolean {
    return this.cliMissing;
  }

  /** Drop a session; if it is the open one, fall back to a blank conversation. */
  async forget(id: string): Promise<void> {
    await this.store.remove(id);
    if (this.session.id === id) {
      this.stop();
      this.session = newSession(defaultCwd());
    }
    this.onChangeEmitter.fire();
  }

  stop(): void {
    this.handle?.cancel();
    this.handle = undefined;
  }

  /** Approve a blocked tool, then re-run the same prompt on the same conversation. */
  async approve(rule: string): Promise<void> {
    try {
      addAllowRule(rule);
    } catch (error) {
      this.append({ role: 'error', text: String(error) });
      return;
    }
    this.append({ role: 'notice', text: `Allowed \`${rule}\`. Retrying...` });
    if (this.lastPrompt) await this.execute(this.lastPrompt, { record: false });
  }

  async send(text: string): Promise<void> {
    if (!text.trim() || this.handle) return;

    if (this.cliMissing) {
      this.append({
        role: 'error',
        text: 'The Antigravity CLI (`agy`) was not found. Install it, then reload the window — '
          + 'or set the full path in the `agy.executablePath` setting.',
      });
      return;
    }

    const account = this.account();
    if (!account.active) {
      this.append({
        role: 'error',
        text: account.disconnected
          ? 'Disconnected from Antigravity in this extension. Sign in again from the account menu.'
          : 'Not signed in. Run `agy` in a terminal to sign in with Google, then reload.',
      });
      return;
    }
    const config = vscode.workspace.getConfiguration('agy');
    const prompt = composePrompt(text, currentContext(config.get('includeDiagnostics', true)));

    this.append({ role: 'user', text });
    if (this.session.messages.filter((m) => m.role === 'user').length === 1) {
      this.session.title = titleFrom(text);
    }
    await this.execute(prompt, { record: true });
  }

  private async execute(prompt: string, { record }: { record: boolean }): Promise<void> {
    if (record) this.lastPrompt = prompt;
    this.runId += 1;
    this.runWrites = [];
    const config = vscode.workspace.getConfiguration('agy');
    const cliPath = resolveCliPath(config.get('executablePath', ''));

    this.handle = run(
      cliPath,
      {
        prompt,
        cwd: this.session.cwd,
        // Without this the CLI runs tools in its own scratch dir instead of the
        // project, unless the folder happens to be in trustedWorkspaces.
        addDirs: workspaceDirs(),
        conversationId: this.session.conversationId,
        model: this.effectiveModel(),
        agent: config.get('agent', ''),
        effort: config.get('effort', ''),
        mode: config.get('mode', ''),
        sandbox: config.get('sandbox', false),
        skipPermissions: config.get<string>('permissionMode', 'approve') === 'skip',
        timeoutMinutes: config.get('printTimeoutMinutes', 30),
        env: {
          ...config.get<Record<string, string>>('environmentVariables', {}),
          ...(this.approvalToken ? { [TOKEN_ENV]: this.approvalToken } : {}),
        },
      },
      {
        onEvent: (event) => this.handleEvent(event),
        onStderr: (chunk) => this.log.append(chunk),
      },
    );
    this.changed();

    try {
      await this.handle.done;
    } catch (error) {
      if (isMissingCli(error)) {
        this.cliMissing = true;
        this.append({
          role: 'error',
          text: `Could not start \`${cliPath}\`. Install the Antigravity CLI, or set \`agy.executablePath\`.`,
        });
      } else {
        this.append({ role: 'error', text: `Failed to run ${cliPath}: ${String(error)}` });
      }
    } finally {
      this.handle = undefined;
      this.publishChanges();
      this.changed();
    }
  }

  /** Summarise what the agent wrote so the user can diff or undo it. */
  private publishChanges(): void {
    if (this.runWrites.length === 0) return;
    const files = [...this.runWrites];
    this.runWrites = [];
    this.session.changedFiles = [
      ...new Set([...(this.session.changedFiles ?? []), ...files]),
    ];
    this.session.messages.push({
      role: 'changes',
      text: `${files.length} file${files.length === 1 ? '' : 's'} changed`,
      files,
    });
  }

  private handleEvent(event: StreamEvent): void {
    if (event.event === 'init') {
      this.session.conversationId = event.conversation_id;
      this.changed();
      return;
    }

    if (event.event === 'step_update') {
      const written = writtenPath(event.step_update, this.session.cwd);
      if (written && !this.runWrites.includes(written)) this.runWrites.push(written);
      if (applyStepUpdate(this.session.messages, event.step_update, this.runId)) this.changed();
      return;
    }

    if (event.event === 'result') {
      const statusMessage = resultStatusMessage(event.result, lastToolOfRun(this.session.messages, this.runId));
      if (statusMessage && !this.hasEquivalentNotice(statusMessage)) this.append(statusMessage);
      const summary = describeUsage(event.result.usage, event.result.duration_seconds);
      if (summary) this.session.messages.push({ role: 'usage', text: summary });
    }
  }

  private hasEquivalentNotice(message: ChatMessage): boolean {
    return message.role === 'notice'
      && message.rule !== undefined
      && this.session.messages.some((m) => m.role === 'notice' && m.rule === message.rule && m.text === message.text);
  }
}

function defaultCwd(): string {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
}

function workspaceDirs(): string[] {
  return (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
}
