import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { shouldBypassApproval, waitForSocket } = require('../hook/bridge.js') as {
  shouldBypassApproval: (authenticatedRun: boolean) => boolean;
  waitForSocket: (
    socketPath: string,
    timeoutMs: number,
    exists: (socketPath: string) => boolean,
    pause: (ms: number) => Promise<void>,
  ) => Promise<boolean>;
};

test('the approval bridge waits briefly for a socket that appears during restart', async () => {
  let checks = 0;

  const ready = await waitForSocket(
    '/tmp/agy-vscode/restarting.sock',
    1_000,
    () => {
      checks += 1;
      return checks === 3;
    },
    async () => undefined,
  );

  assert.equal(ready, true);
  assert.equal(checks, 3);
});

test('the approval bridge stops waiting when the socket never appears', async () => {
  const ready = await waitForSocket(
    '/tmp/agy-vscode/missing.sock',
    0,
    () => false,
    async () => undefined,
  );

  assert.equal(ready, false);
});

test('manual terminal runs bypass the approval socket', () => {
  assert.equal(shouldBypassApproval(false), true);
  assert.equal(shouldBypassApproval(true), false);
});
