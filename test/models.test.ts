import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseModelLine, parseModels } from '../dist/models.js';

// Verbatim output of `agy models` when stdout is not a TTY.
const CLI_OUTPUT = [
  'gemini-3.6-flash-high\tGemini 3.6 Flash (High)',
  'gemini-3.6-flash-medium\tGemini 3.6 Flash (Medium)',
  'gemini-3.6-flash-low\tGemini 3.6 Flash (Low)',
  'gemini-3.5-flash-high\tGemini 3.5 Flash (High)',
  'gemini-3.5-flash-medium\tGemini 3.5 Flash (Medium)',
  'gemini-3.5-flash-low\tGemini 3.5 Flash (Low)',
  'gemini-3.1-pro-high\tGemini 3.1 Pro (High)',
  'gemini-3.1-pro-low\tGemini 3.1 Pro (Low)',
  'claude-sonnet-4-6\tClaude Sonnet 4.6 (Thinking)',
  'claude-opus-4-6-thinking\tClaude Opus 4.6 (Thinking)',
  'gpt-oss-120b-medium\tGPT-OSS 120B (Medium)',
].join('\n');

test('parses the CLI model list into ids, labels and Fast tags', () => {
  const models = parseModels(CLI_OUTPUT);

  assert.equal(models.length, 11);
  assert.deepEqual(models[0], {
    id: 'gemini-3.6-flash-high',
    label: 'Gemini 3.6 Flash (High)',
    fast: true,
  });
  assert.deepEqual(models[10], {
    id: 'gpt-oss-120b-medium',
    label: 'GPT-OSS 120B (Medium)',
    fast: false,
  });

  // Only the Flash models carry the Fast tag, as in the IDE picker.
  assert.deepEqual(
    models.filter((m) => m.fast).map((m) => m.id),
    [
      'gemini-3.6-flash-high',
      'gemini-3.6-flash-medium',
      'gemini-3.6-flash-low',
      'gemini-3.5-flash-high',
      'gemini-3.5-flash-medium',
      'gemini-3.5-flash-low',
    ],
  );
});

test('falls back to the id when the label column is missing', () => {
  assert.deepEqual(parseModelLine('some-new-model'), {
    id: 'some-new-model',
    label: 'some-new-model',
    fast: false,
  });
});

test('blank lines are dropped', () => {
  assert.equal(parseModels('\n\ngemini-3.1-pro-low\tGemini 3.1 Pro (Low)\n\n').length, 1);
});
