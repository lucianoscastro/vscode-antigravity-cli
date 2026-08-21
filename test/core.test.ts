import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildArgs, createNdjsonParser } from '../dist/cli.js';
import { addAllowRule, commandBinary, listAllowRules, ruleForDeniedStep } from '../dist/permissions.js';
import type { StreamEvent, StepUpdate } from '../src/types.ts';

test('ndjson parser reassembles events split across chunks', () => {
  const seen: StreamEvent[] = [];
  const parser = createNdjsonParser((e) => seen.push(e));

  // A single event delivered in three pieces, with a second event trailing.
  parser.feed('{"event":"init","conversation_id":"abc"');
  parser.feed(',"init":{"model":"gemini-3.1-pro-high"}}\n{"event":"res');
  parser.feed('ult","result":{"conversation_id":"abc","status":"SUCCESS"}}\n');

  assert.equal(seen.length, 2);
  assert.equal(seen[0].event, 'init');
  assert.equal(seen[1].event, 'result');
});

test('ndjson parser survives a non-json line and flushes a trailing event', () => {
  const seen: StreamEvent[] = [];
  const bad: string[] = [];
  const parser = createNdjsonParser((e) => seen.push(e), (l) => bad.push(l));

  // The CLI prints its soft-deny notice as bare text on stdout.
  parser.feed('jetski: no output produced - a tool required permission\n');
  parser.feed('{"event":"result","result":{"conversation_id":"x","status":"SUCCESS"}}');
  parser.flush();

  assert.equal(bad.length, 1);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].event, 'result');
});

test('buildArgs resumes a conversation and forwards options', () => {
  const args = buildArgs({
    prompt: 'hi',
    cwd: '/tmp',
    conversationId: 'c1',
    model: 'gemini-3.1-pro-high',
    effort: 'high',
    mode: 'plan',
    skipPermissions: false,
    timeoutMinutes: 30,
  });

  assert.deepEqual(args.slice(0, 4), ['-p', 'hi', '--output-format', 'stream-json']);
  assert.ok(args.includes('--conversation') && args.includes('c1'));
  assert.ok(args.includes('--print-timeout') && args.includes('30m'));
  assert.ok(!args.includes('--dangerously-skip-permissions'));
});

test('commandBinary skips leading environment assignments', () => {
  assert.equal(commandBinary('npm test'), 'npm');
  assert.equal(commandBinary('  NODE_ENV=test npm run build '), 'npm');
  assert.equal(commandBinary('/usr/bin/git status'), '/usr/bin/git');
});

test('a denied run_command maps to a command() rule', () => {
  const step: StepUpdate = {
    conversation_id: 'c',
    step_index: 3,
    state: 'ERROR',
    step_type: 'tool',
    tool_name: 'run_command',
    tool_info: {
      name: 'run_command',
      parameters: { CommandLine: 'npm test' },
      error: { type: 'TOOL_ERROR', message: 'User denied permission to run command:\nnpm test' },
    },
  };

  const denied = ruleForDeniedStep(step);
  assert.equal(denied?.rule, 'command(npm)');
  assert.equal(denied?.detail, 'npm test');
});

test('a successful tool step is not treated as a denial', () => {
  const step: StepUpdate = {
    conversation_id: 'c',
    step_index: 3,
    state: 'DONE',
    step_type: 'tool',
    tool_name: 'run_command',
    tool_info: { name: 'run_command', parameters: { CommandLine: 'ls' } },
  };
  assert.equal(ruleForDeniedStep(step), undefined);
});

test('addAllowRule appends without dropping other settings', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'agy-')), 'settings.json');
  writeFileSync(path, JSON.stringify({
    allowNonWorkspaceAccess: true,
    permissions: { allow: ['command(mkdir)'] },
    trustedWorkspaces: ['/home/x'],
  }));

  assert.equal(addAllowRule('command(npm)', path), true);
  assert.equal(addAllowRule('command(npm)', path), false, 'duplicate must be a no-op');

  const written = JSON.parse(readFileSync(path, 'utf8'));
  assert.deepEqual(written.permissions.allow, ['command(mkdir)', 'command(npm)']);
  assert.equal(written.allowNonWorkspaceAccess, true);
  assert.deepEqual(written.trustedWorkspaces, ['/home/x']);
  assert.deepEqual(listAllowRules(path), ['command(mkdir)', 'command(npm)']);
});

test('addAllowRule creates the file when it does not exist', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'agy-')), 'nested', 'settings.json');
  assert.equal(addAllowRule('command(git)', path), true);
  assert.deepEqual(listAllowRules(path), ['command(git)']);
});
