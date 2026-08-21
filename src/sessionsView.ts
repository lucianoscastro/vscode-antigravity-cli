import * as vscode from 'vscode';
import { relativeTime, type Session, type SessionStore } from './sessions';

/** A row in the sessions list; carries the session it stands for. */
class SessionItem extends vscode.TreeItem {
  constructor(readonly session: Session, active: boolean) {
    super(session.title, vscode.TreeItemCollapsibleState.None);

    const turns = session.messages.filter((m) => m.role === 'user').length;
    this.id = session.id;
    this.description = relativeTime(session.updatedAt);
    this.tooltip = new vscode.MarkdownString(
      [
        `**${session.title}**`,
        '',
        `${turns} message${turns === 1 ? '' : 's'} · ${relativeTime(session.updatedAt)}`,
        '',
        `\`${session.cwd}\``,
      ].join('\n'),
    );
    this.iconPath = new vscode.ThemeIcon(active ? 'comment-discussion' : 'comment');
    this.contextValue = 'agySession';
    this.command = {
      command: 'agy.resumeSession',
      title: 'Resume',
      arguments: [session.id],
    };
  }
}

export class SessionTreeProvider implements vscode.TreeDataProvider<SessionItem> {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;

  constructor(
    private readonly store: SessionStore,
    private readonly activeId: () => string,
  ) {}

  refresh(): void {
    this.emitter.fire();
  }

  getTreeItem(item: SessionItem): vscode.TreeItem {
    return item;
  }

  getChildren(): SessionItem[] {
    const active = this.activeId();
    return this.store.history().map((s) => new SessionItem(s, s.id === active));
  }
}
