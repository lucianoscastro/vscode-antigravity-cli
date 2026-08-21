import type { Memento } from 'vscode';

export interface ChatMessage {
  role: 'user' | 'agent' | 'tool' | 'error' | 'notice' | 'changes' | 'usage';
  text: string;
  toolName?: string;
  state?: string;
  /** `runId:stepIndex`, used to merge streamed updates into one message. */
  stepKey?: string;
  /** Set on denial notices so the webview can offer an approve button. */
  rule?: string;
  /** Set on `changes` messages: files the agent wrote in that run. */
  files?: string[];
  /** Set on tool rows that reference a file, making the row clickable. */
  filePath?: string;
}

export interface Session {
  id: string;
  /** conversation_id from the CLI; absent until the first run completes. */
  conversationId?: string;
  title: string;
  cwd: string;
  messages: ChatMessage[];
  updatedAt: number;
  /** Absolute paths the agent wrote to during this conversation. */
  changedFiles?: string[];
}

const KEY = 'agy.sessions';
const MAX_SESSIONS = 50;

/** Conversation history for the current workspace, newest first. */
export class SessionStore {
  constructor(private readonly memento: Memento) {}

  all(): Session[] {
    return (this.memento.get<Session[]>(KEY) ?? []).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /** Sessions worth listing: an untouched blank conversation is not history. */
  history(): Session[] {
    return this.all().filter((s) => s.messages.length > 0);
  }

  get(id: string): Session | undefined {
    return this.all().find((s) => s.id === id);
  }

  async save(session: Session): Promise<void> {
    const others = this.all().filter((s) => s.id !== session.id);
    const kept = [{ ...session, updatedAt: Date.now() }, ...others].slice(0, MAX_SESSIONS);
    await this.memento.update(KEY, kept);
  }

  async remove(id: string): Promise<void> {
    await this.memento.update(KEY, this.all().filter((s) => s.id !== id));
  }

  async rename(id: string, title: string): Promise<void> {
    const session = this.get(id);
    if (!session) return;
    await this.save({ ...session, title });
  }

  async clear(): Promise<void> {
    await this.memento.update(KEY, []);
  }
}

export function newSession(cwd: string): Session {
  return {
    id: `s${Date.now().toString(36)}`,
    title: 'New conversation',
    cwd,
    messages: [],
    updatedAt: Date.now(),
  };
}

/** First line of the first user message, trimmed to fit a list row. */
export function titleFrom(text: string): string {
  const line = text.split('\n').find((l) => l.trim()) ?? 'New conversation';
  return line.length > 60 ? line.slice(0, 57) + '...' : line;
}

/** "just now", "5m ago", "3h ago", "2d ago" — for history rows. */
export function relativeTime(timestamp: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - timestamp) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}
