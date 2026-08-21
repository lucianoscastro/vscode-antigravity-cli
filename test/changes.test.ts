import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writtenPath } from '../dist/changes.js';
import type { StepUpdate } from '../src/types.ts';

function toolStep(name: string, params: Record<string, unknown>, state = 'DONE'): StepUpdate {
  return {
    conversation_id: 'c',
    step_index: 1,
    state: state as StepUpdate['state'],
    step_type: 'tool',
    tool_name: name,
    tool_info: { name, parameters: params },
  };
}

test('write tools report the file they touched', () => {
  assert.equal(
    writtenPath(toolStep('write_to_file', { TargetFile: '/w/src/a.ts' }), '/w'),
    '/w/src/a.ts',
  );
  assert.equal(
    writtenPath(toolStep('replace_file_content', { AbsolutePath: '/w/b.ts' }), '/w'),
    '/w/b.ts',
  );
});

test('a relative path is resolved against the conversation cwd', () => {
  assert.equal(writtenPath(toolStep('write_to_file', { TargetFile: 'src/a.ts' }), '/w'), '/w/src/a.ts');
});

test('read-only tools are not reported as changes', () => {
  assert.equal(writtenPath(toolStep('view_file', { TargetFile: '/w/a.ts' }), '/w'), undefined);
  assert.equal(writtenPath(toolStep('grep_search', { Query: 'x' }), '/w'), undefined);
  assert.equal(writtenPath(toolStep('run_command', { CommandLine: 'ls' }), '/w'), undefined);
});

test('a failed write is not reported, since nothing landed on disk', () => {
  assert.equal(
    writtenPath(toolStep('write_to_file', { TargetFile: '/w/a.ts' }, 'ERROR'), '/w'),
    undefined,
  );
});

test('a write without a usable path parameter is skipped', () => {
  assert.equal(writtenPath(toolStep('write_to_file', {}), '/w'), undefined);
});
