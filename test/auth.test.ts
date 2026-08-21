import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { authStatus, statusLabel } from '../dist/auth.js';

function files(accounts?: unknown, creds?: unknown) {
  const dir = mkdtempSync(join(tmpdir(), 'agy-auth-'));
  const a = join(dir, 'google_accounts.json');
  const c = join(dir, 'oauth_creds.json');
  if (accounts !== undefined) writeFileSync(a, JSON.stringify(accounts));
  if (creds !== undefined) writeFileSync(c, JSON.stringify(creds));
  return [a, c] as const;
}

const NOW = 1_786_600_000_000;

test('a refresh token means signed in, even with an expired access token', () => {
  const [a, c] = files(
    { active: 'me@example.com', old: [] },
    { refresh_token: 'r', access_token: 'a', expiry_date: NOW - 60_000 },
  );

  const status = authStatus(a, c, NOW);
  assert.equal(status.signedIn, true, 'expiry alone must not read as signed out');
  assert.equal(status.account, 'me@example.com');
  assert.equal(status.accessTokenStale, true);
});

test('a fresh access token is not marked stale', () => {
  const [a, c] = files(
    { active: 'me@example.com' },
    { refresh_token: 'r', expiry_date: NOW + 3_600_000 },
  );
  assert.equal(authStatus(a, c, NOW).accessTokenStale, false);
});

test('without a refresh token the session cannot be renewed', () => {
  const [a, c] = files({ active: 'me@example.com' }, { access_token: 'a', expiry_date: NOW + 1000 });
  const status = authStatus(a, c, NOW);
  assert.equal(status.signedIn, false);
  assert.equal(status.account, 'me@example.com', 'still report who was signed in');
});

test('missing or corrupt files read as signed out instead of throwing', () => {
  const [a, c] = files();
  assert.equal(authStatus(a, c, NOW).signedIn, false);

  const dir = mkdtempSync(join(tmpdir(), 'agy-auth-'));
  const bad = join(dir, 'oauth_creds.json');
  writeFileSync(bad, '{not json');
  assert.equal(authStatus(a, bad, NOW).signedIn, false);
});

test('the status bar label reflects each state', () => {
  assert.equal(statusLabel({ signedIn: false }), '$(warning) Antigravity: sign in');
  assert.equal(
    statusLabel({ signedIn: true, account: 'me@example.com' }),
    '$(account) me@example.com',
  );
});
