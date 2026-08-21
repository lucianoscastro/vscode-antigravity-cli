import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bridgeCommand, enableEditReview, syncEditReview, HOOK_NAME } from '../dist/hooksConfig.js';
import { isMissingCli } from '../dist/cli.js';

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'agy-port-'));
  const bridge = join(dir, 'bridge.js');
  writeFileSync(bridge, '// bridge v1');
  // Never touch the real ~/.gemini during tests.
  return { hooks: join(dir, 'hooks.json'), bridge, dest: join(dir, 'installed-bridge.js'), dir };
}

function commandIn(hooksPath: string): string {
  const d = JSON.parse(readFileSync(hooksPath, 'utf8'));
  return d[HOOK_NAME].PreToolUse[0].hooks[0].command;
}

test('the bridge command uses the right env syntax per platform', () => {
  const unix = bridgeCommand('/usr/share/code/code', '/home/u/bridge.js', 'linux');
  assert.match(unix, /^ELECTRON_RUN_AS_NODE=1 /);

  // cmd.exe does not understand `VAR=value command`.
  const win = bridgeCommand('C:\\VS Code\\Code.exe', 'C:\\bridge.js', 'win32');
  assert.match(win, /^set "ELECTRON_RUN_AS_NODE=1" && /);
  assert.match(win, /"C:\\VS Code\\Code\.exe"/, 'paths with spaces stay quoted');
});

test('sync re-points the hook after VS Code moves', () => {
  const { hooks, bridge, dest } = scratch();
  enableEditReview(bridge, '/old/path/code', hooks, dest);
  assert.match(commandIn(hooks), /\/old\/path\/code/);

  const changed = syncEditReview(bridge, '/new/path/code', hooks, dest);
  assert.equal(changed, true, 'a moved binary must be detected');
  assert.match(commandIn(hooks), /\/new\/path\/code/);
});

test('sync refreshes the copied bridge when the extension updates', () => {
  const { hooks, bridge, dest } = scratch();
  enableEditReview(bridge, '/usr/share/code/code', hooks, dest);
  assert.equal(readFileSync(dest, 'utf8'), '// bridge v1');

  writeFileSync(bridge, '// bridge v2');
  syncEditReview(bridge, '/usr/share/code/code', hooks, dest);

  assert.equal(readFileSync(dest, 'utf8'), '// bridge v2', 'stale bridge must be replaced');
});

test('sync does nothing when edit review was never enabled', () => {
  const { hooks, bridge, dest } = scratch();
  assert.equal(syncEditReview(bridge, '/usr/share/code/code', hooks, dest), false);
  assert.equal(existsSync(hooks), false, 'must not create a hooks file uninvited');
});

test('a missing binary is told apart from other failures', () => {
  assert.equal(isMissingCli({ code: 'ENOENT' }), true);
  assert.equal(isMissingCli({ code: 'EACCES' }), true);
  assert.equal(isMissingCli({ code: 'ETIMEDOUT' }), false);
  assert.equal(isMissingCli(new Error('exited with 1')), false);
  assert.equal(isMissingCli(undefined), false);
});
