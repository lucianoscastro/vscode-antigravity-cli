import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionStore, newSession, relativeTime, titleFrom } from '../dist/sessions.js';

/** Stand-in for vscode.Memento, which is just get/update over a key. */
function fakeMemento() {
  const data = new Map<string, unknown>();
  return {
    get: (key: string) => data.get(key),
    update: async (key: string, value: unknown) => void data.set(key, value),
  };
}

function sessionWith(id: string, messageCount: number, updatedAt: number) {
  return {
    id,
    title: `session ${id}`,
    cwd: '/w',
    updatedAt,
    messages: Array.from({ length: messageCount }, () => ({ role: 'user' as const, text: 'hi' })),
  };
}

test('history lists saved conversations newest first and skips blank ones', async () => {
  const store = new SessionStore(fakeMemento() as never);

  await store.save(sessionWith('old', 2, 1));
  await store.save(sessionWith('blank', 0, 2));
  await store.save(sessionWith('recent', 3, 3));

  const history = store.history();
  assert.deepEqual(history.map((s) => s.id), ['recent', 'old'], 'blank conversation is not history');
});

test('saving the same session twice updates it instead of duplicating', async () => {
  const store = new SessionStore(fakeMemento() as never);
  const session = sessionWith('s1', 1, 1);

  await store.save(session);
  await store.save({ ...session, title: 'renamed' });

  assert.equal(store.all().length, 1);
  assert.equal(store.all()[0].title, 'renamed');
});

test('a new conversation does not erase the previous one', async () => {
  const store = new SessionStore(fakeMemento() as never);
  await store.save(sessionWith('first', 2, 1));
  await store.save(newSession('/w'));

  // The earlier conversation must survive so history can offer it.
  assert.ok(store.all().some((s) => s.id === 'first'));
  assert.deepEqual(store.history().map((s) => s.id), ['first']);
});

test('remove and clear drop sessions', async () => {
  const store = new SessionStore(fakeMemento() as never);
  await store.save(sessionWith('a', 1, 1));
  await store.save(sessionWith('b', 1, 2));

  await store.remove('a');
  assert.deepEqual(store.all().map((s) => s.id), ['b']);

  await store.clear();
  assert.equal(store.all().length, 0);
});

test('relativeTime reads naturally at each boundary', () => {
  const now = Date.parse('2026-08-12T12:00:00Z');
  const ago = (ms: number) => relativeTime(now - ms, now);

  assert.equal(ago(5_000), 'just now');
  assert.equal(ago(5 * 60_000), '5m ago');
  assert.equal(ago(3 * 3_600_000), '3h ago');
  assert.equal(ago(2 * 86_400_000), '2d ago');
});

test('titleFrom uses the first non-empty line, truncated', () => {
  assert.equal(titleFrom('\n\nfix the parser\nmore detail'), 'fix the parser');
  assert.equal(titleFrom('x'.repeat(80)).length, 60);
});
