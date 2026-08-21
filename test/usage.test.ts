import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeUsage, referencedFile } from '../dist/transcript.js';

test('usage summarises the token fields the CLI reports', () => {
  // Verbatim shape from a real `result` event.
  const summary = describeUsage(
    { input_tokens: 25103, output_tokens: 473, thinking_tokens: 355, cache_read_tokens: 0, total_tokens: 25576 },
    12.4,
  );
  assert.equal(summary, '25.1k in · 473 out · 355 thinking · 12s');
});

test('zero-valued fields are left out', () => {
  assert.equal(describeUsage({ input_tokens: 900, output_tokens: 0 }), '900 in');
});

test('no usage means no line at all', () => {
  assert.equal(describeUsage(undefined), undefined);
  assert.equal(describeUsage({}), undefined);
});

test('a sub-second run does not print a duration', () => {
  assert.equal(describeUsage({ input_tokens: 10 }, 0.4), '10 in');
});

test('referencedFile picks the path a tool worked on', () => {
  assert.equal(referencedFile({ TargetFile: '/w/a.ts' }), '/w/a.ts');
  assert.equal(referencedFile({ AbsolutePath: '/w/b.ts' }), '/w/b.ts');
  assert.equal(referencedFile({ CommandLine: 'ls' }), undefined);
  assert.equal(referencedFile(undefined), undefined);
});
