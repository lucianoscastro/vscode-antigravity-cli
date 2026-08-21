import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyStepUpdate, describeTool } from '../dist/transcript.js';
import type { ChatMessage } from '../src/sessions.ts';
import type { StepUpdate } from '../src/types.ts';

function agentDelta(stepIndex: number, text: string, state: 'ACTIVE' | 'DONE'): StepUpdate {
  return {
    conversation_id: 'c',
    step_index: stepIndex,
    state,
    step_type: 'agent_response',
    text_delta: text,
  };
}

test('incremental deltas merge into one message instead of splitting it', () => {
  const messages: ChatMessage[] = [];

  // Exactly what the CLI emits: partial slices sharing one step_index.
  applyStepUpdate(messages, agentDelta(2, 'Olá! Como p', 'ACTIVE'), 1);
  applyStepUpdate(messages, agentDelta(2, 'osso ajudar você', 'ACTIVE'), 1);
  applyStepUpdate(messages, agentDelta(2, ' hoje?', 'DONE'), 1);

  assert.equal(messages.length, 1, 'must be one bubble, not three');
  assert.equal(messages[0].text, 'Olá! Como posso ajudar você hoje?');
  assert.equal(messages[0].role, 'agent');
});

test('a later run does not merge into the previous run at the same step_index', () => {
  const messages: ChatMessage[] = [];
  applyStepUpdate(messages, agentDelta(2, 'first answer', 'DONE'), 1);
  applyStepUpdate(messages, agentDelta(2, 'second answer', 'DONE'), 2);

  assert.equal(messages.length, 2);
  assert.deepEqual(messages.map((m) => m.text), ['first answer', 'second answer']);
});

test('a tool call updates its row in place from ACTIVE to DONE', () => {
  const messages: ChatMessage[] = [];
  const base = {
    conversation_id: 'c',
    step_index: 3,
    step_type: 'tool',
    tool_name: 'run_command',
    tool_info: { name: 'run_command', parameters: { CommandLine: 'npm test' } },
  };

  applyStepUpdate(messages, { ...base, state: 'ACTIVE' } as StepUpdate, 1);
  applyStepUpdate(messages, { ...base, state: 'DONE' } as StepUpdate, 1);

  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, 'run_command: npm test');
  assert.equal(messages[0].state, 'DONE');
});

test('a denied tool becomes an approvable notice', () => {
  const messages: ChatMessage[] = [];
  applyStepUpdate(
    messages,
    {
      conversation_id: 'c',
      step_index: 3,
      state: 'ERROR',
      step_type: 'tool',
      tool_name: 'run_command',
      tool_info: {
        name: 'run_command',
        parameters: { CommandLine: 'npm test' },
        error: { message: 'User denied permission to run command:\nnpm test' },
      },
    } as StepUpdate,
    1,
  );

  assert.equal(messages.length, 1);
  assert.equal(messages[0].role, 'notice');
  assert.equal(messages[0].rule, 'command(npm)');
});

test('bookkeeping steps are ignored', () => {
  const messages: ChatMessage[] = [];
  const changed = applyStepUpdate(
    messages,
    { conversation_id: 'c', step_index: 0, state: 'DONE', step_type: 'user_input' } as StepUpdate,
    1,
  );
  assert.equal(changed, false);
  assert.equal(messages.length, 0);
});

test('describeTool falls back to the bare name without useful parameters', () => {
  assert.equal(describeTool('finish', {}), 'finish');
  assert.equal(describeTool('view_file', { TargetFile: '/a/b.ts' }), 'view_file: /a/b.ts');
});
