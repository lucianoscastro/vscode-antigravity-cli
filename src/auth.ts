import { readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Credentials live in the shared Gemini directory, not per-tool. */
export const GEMINI_DIR = join(homedir(), '.gemini');
export const ACCOUNTS_PATH = join(GEMINI_DIR, 'google_accounts.json');
export const CREDENTIALS_PATH = join(GEMINI_DIR, 'oauth_creds.json');

export interface Profile {
  name?: string;
  email?: string;
  /** Google avatar URL from the id_token, if the account has one. */
  picture?: string;
}

export interface AuthStatus {
  signedIn: boolean;
  /** Email of the active Google account, when known. */
  account?: string;
  /**
   * The access token is past its expiry. Not a sign-out: the CLI refreshes it
   * silently as long as a refresh token is present.
   */
  accessTokenStale?: boolean;
  profile?: Profile;
}

/**
 * Read the profile claims out of the OIDC id_token. This is a plain base64
 * payload, so no network call and no signature check — it is only used to
 * label the UI, never to authorise anything.
 */
export function decodeIdToken(idToken: unknown): Profile | undefined {
  if (typeof idToken !== 'string') return undefined;
  const payload = idToken.split('.')[1];
  if (!payload) return undefined;
  try {
    const padded = payload.replace(/-/g, '+').replace(/_/g, '/');
    const json = Buffer.from(padded, 'base64').toString('utf8');
    const claims = JSON.parse(json) as Record<string, unknown>;
    const pick = (key: string) => (typeof claims[key] === 'string' ? (claims[key] as string) : undefined);
    return { name: pick('name'), email: pick('email'), picture: pick('picture') };
  } catch {
    return undefined;
  }
}

/** Initials for the avatar placeholder, e.g. "Luciano Castro" -> "LC". */
export function initialsFor(profile: Profile | undefined): string {
  const source = profile?.name ?? profile?.email ?? '';
  const parts = source.split(/[\s.@_-]+/).filter(Boolean);
  const letters = parts.slice(0, 2).map((p) => p[0]).join('');
  return (letters || '?').toUpperCase();
}

function readJson(path: string): Record<string, unknown> | undefined {
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/**
 * Whether `agy` has usable credentials, judged from what the CLI wrote to disk.
 * Sign-in is only possible interactively, so the extension reads state rather
 * than owning the OAuth flow.
 */
export function authStatus(
  accountsPath = ACCOUNTS_PATH,
  credentialsPath = CREDENTIALS_PATH,
  now = Date.now(),
): AuthStatus {
  const credentials = readJson(credentialsPath);
  const accounts = readJson(accountsPath);

  const active = accounts?.active;
  const profile = decodeIdToken(credentials?.id_token);
  const account = typeof active === 'string' && active.trim()
    ? active.trim()
    : profile?.email;

  // A refresh token is what keeps the session alive; without it the CLI must
  // prompt again even if a stale access token is still on disk.
  const hasRefresh = typeof credentials?.refresh_token === 'string'
    && (credentials.refresh_token as string).length > 0;

  if (!hasRefresh) return { signedIn: false, account, profile };

  const expiry = credentials?.expiry_date;
  const accessTokenStale = typeof expiry === 'number' ? expiry < now : false;

  return { signedIn: true, account, accessTokenStale, profile };
}

/** Short label for the status bar. */
export function statusLabel(status: AuthStatus): string {
  if (!status.signedIn) return '$(warning) Antigravity: sign in';
  return `$(account) ${status.account ?? 'Antigravity'}`;
}
