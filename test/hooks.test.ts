import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bridgeCommand, disableEditReview, enableEditReview, isEnabled, syncEditReview, HOOK_NAME } from '../dist/hooksConfig.js';
import { proposedEdit, socketPathFor } from '../dist/approval.js';

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'agy-hooks-'));
  return { hooks: join(dir, 'hooks.json'), bridge: join(dir, 'bridge.js'), dest: join(dir, 'installed-bridge.js') };
}

test('enabling installs a PreToolUse hook for the edit tools', () => {
  const { hooks, bridge, dest } = scratch();
  writeFileSync(bridge, '// bridge');

  enableEditReview(bridge, '/usr/share/code/code', hooks, dest);

  const written = JSON.parse(readFileSync(hooks, 'utf8'));
  const entry = written[HOOK_NAME].PreToolUse[0];
  assert.match(entry.matcher, /write_to_file/);
  assert.match(entry.matcher, /replace_file_content/);
  assert.equal(entry.hooks[0].type, 'command');
  assert.ok(entry.hooks[0].timeout >= 60, 'must outlast a human deciding');
  assert.equal(isEnabled(hooks), true);
});

test('enabling preserves hooks the user already had', () => {
  const { hooks, bridge, dest } = scratch();
  writeFileSync(bridge, '// bridge');
  writeFileSync(hooks, JSON.stringify({ 'my-linter': { PostToolUse: [{ matcher: 'run_command', hooks: [] }] } }));

  enableEditReview(bridge, '/usr/share/code/code', hooks, dest);

  const written = JSON.parse(readFileSync(hooks, 'utf8'));
  assert.ok(written['my-linter'], 'existing hook must survive');
  assert.ok(written[HOOK_NAME]);
});

test('disabling removes only our entry', () => {
  const { hooks, bridge, dest } = scratch();
  writeFileSync(bridge, '// bridge');
  writeFileSync(hooks, JSON.stringify({ 'my-linter': { PostToolUse: [] } }));
  enableEditReview(bridge, '/usr/share/code/code', hooks, dest);

  assert.equal(disableEditReview(hooks), true);
  const written = JSON.parse(readFileSync(hooks, 'utf8'));
  assert.ok(written['my-linter']);
  assert.equal(HOOK_NAME in written, false);
  assert.equal(disableEditReview(hooks), false, 'second call is a no-op');
});

test('the bridge command runs VS Code as a Node runtime', () => {
  const command = bridgeCommand('/usr/share/code/code', '/home/u/.gemini/config/bridge.js');
  assert.match(command, /ELECTRON_RUN_AS_NODE=1/);
  assert.match(command, /"\/usr\/share\/code\/code"/);
  assert.match(command, /"\/home\/u\/\.gemini\/config\/bridge\.js"/);
});

test('proposedEdit pulls the target and new content out of a tool call', () => {
  const edit = proposedEdit({
    toolCall: { name: 'write_to_file', args: { TargetFile: '/w/a.ts', CodeContent: 'x = 1', Overwrite: true } },
  });
  assert.deepEqual(edit, { path: '/w/a.ts', content: 'x = 1' });
});

test('a replace tool has a target but no previewable content', () => {
  const edit = proposedEdit({ toolCall: { name: 'replace_file_content', args: { TargetFile: '/w/a.ts' } } });
  assert.deepEqual(edit, { path: '/w/a.ts', content: undefined });
});

test('a tool call without a file is not an edit', () => {
  assert.equal(proposedEdit({ toolCall: { name: 'run_command', args: { CommandLine: 'ls' } } }), undefined);
  assert.equal(proposedEdit({}), undefined);
});

test('socket paths are per-workspace and stable', () => {
  const a = socketPathFor('/home/u/projectA');
  const b = socketPathFor('/home/u/projectB');
  assert.notEqual(a, b, 'different workspaces must not share a socket');
  assert.equal(a, socketPathFor('/home/u/projectA'), 'same workspace is stable');
});

test('the hook stays off tools it cannot decide', () => {
  const { hooks, bridge, dest } = scratch();
  writeFileSync(bridge, '// bridge');

  enableEditReview(bridge, '/usr/share/code/code', hooks, dest);

  const { matcher } = JSON.parse(readFileSync(hooks, 'utf8'))[HOOK_NAME].PreToolUse[0];
  // A hook `allow` does not grant the CLI's permission check, so matching
  // run_command would only add a dialog and still let the run be cancelled.
  assert.doesNotMatch(matcher, /run_command/);
});

test('an installation with an outdated matcher is rewritten', () => {
  const { hooks, bridge, dest } = scratch();
  writeFileSync(bridge, '// bridge');
  enableEditReview(bridge, '/usr/share/code/code', hooks, dest);

  const stale = JSON.parse(readFileSync(hooks, 'utf8'));
  stale[HOOK_NAME].PreToolUse[0].matcher = 'write_to_file';
  writeFileSync(hooks, JSON.stringify(stale));

  assert.equal(syncEditReview(bridge, '/usr/share/code/code', hooks, dest), true, 'must reinstall');
  assert.match(JSON.parse(readFileSync(hooks, 'utf8'))[HOOK_NAME].PreToolUse[0].matcher, /notebook_edit/);
  assert.equal(syncEditReview(bridge, '/usr/share/code/code', hooks, dest), false, 'already current');
});
