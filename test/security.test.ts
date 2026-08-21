import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newToken, socketPathFor, tokenMatches } from '../dist/approval.js';
import { pathConcern } from '../dist/changes.js';

test('a token only matches itself', () => {
  const token = newToken();
  assert.equal(tokenMatches(token, token), true);
  assert.equal(tokenMatches(token, token.slice(0, -1) + '0'), false, 'near miss is rejected');
  assert.equal(tokenMatches(token, ''), false);
  assert.equal(tokenMatches(token, undefined), false);
  assert.equal(tokenMatches(token, 42), false, 'non-strings are rejected, not coerced');
});

test('tokens are long and unpredictable', () => {
  const a = newToken();
  assert.ok(a.length >= 32, 'too short to resist guessing');
  assert.notEqual(a, newToken());
});

test('the socket lives in a private directory, not the workspace', () => {
  const path = socketPathFor('/home/u/project');
  assert.match(path, /agy-vscode/);
  assert.equal(path.startsWith('/home/u/project'), false);
});

test('writes to sensitive paths are flagged', () => {
  const ws = ['/home/u/project'];
  assert.match(pathConcern('/home/u/project/.git/config', ws) ?? '', /\.git/);
  assert.match(pathConcern('/home/u/project/.env', ws) ?? '', /environment/);
  assert.match(pathConcern('/home/u/project/node_modules/x/index.js', ws) ?? '', /node_modules/);
  assert.match(pathConcern('/home/u/project/package-lock.json', ws) ?? '', /lockfile/);
});

test('writes outside the workspace are flagged', () => {
  assert.match(pathConcern('/etc/passwd', ['/home/u/project']) ?? '', /outside the workspace/);
  assert.match(pathConcern('/home/u/other/file.ts', ['/home/u/project']) ?? '', /outside the workspace/);
});

test('an ordinary file inside the workspace is not flagged', () => {
  assert.equal(pathConcern('/home/u/project/src/app.ts', ['/home/u/project']), undefined);
  // A sibling directory sharing a prefix must not count as inside.
  assert.match(pathConcern('/home/u/project-evil/x.ts', ['/home/u/project']) ?? '', /outside/);
});
