#!/usr/bin/env node
/**
 * PreToolUse bridge between the Antigravity CLI and the VS Code extension.
 *
 * The CLI runs this for every edit tool, passing the tool call as JSON on
 * stdin and reading the decision from stdout. We forward it to the VS Code
 * window that owns the workspace and relay the user's answer.
 *
 * Fail direction depends on who started the run, which we learn from a token
 * the extension puts in the environment (hooks inherit the CLI's env):
 *
 *   token present  -> the extension started this run, so it MUST review it.
 *                     Anything going wrong denies the edit (fail-closed).
 *   token absent   -> a plain `agy` run in a terminal. The hook is installed
 *                     globally, so it must not change that behaviour: allow.
 */
const net = require('node:net');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ALLOW = { decision: 'allow' };
const CONNECT_TIMEOUT_MS = 2000;
const SOCKET_APPEAR_TIMEOUT_MS = 10_000;
/** Under the hooks.json timeout so we answer before the CLI kills us. */
const DECISION_TIMEOUT_MS = 110_000;
const SOCKET_POLL_MS = 100;

const token = process.env.AGY_VSCODE_APPROVAL_TOKEN || '';
const authenticated = token.length > 0;
const onFailure = () => (authenticated
  ? { decision: 'deny', reason: 'Antigravity could not reach VS Code for approval.' }
  : ALLOW);

/** Private per-user directory; must match approval.ts in the extension. */
function socketDir() {
  const base = process.env.XDG_RUNTIME_DIR || os.tmpdir();
  return path.join(base, 'agy-vscode');
}

function socketPathFor(workspace) {
  const hash = crypto.createHash('sha1').update(workspace).digest('hex').slice(0, 12);
  const name = `approval-${hash}`;
  return process.platform === 'win32'
    ? path.join('\\\\.\\pipe', `agy-vscode-${name}`)
    : path.join(socketDir(), `${name}.sock`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForSocket(socketPath, timeoutMs = CONNECT_TIMEOUT_MS, exists = fs.existsSync, pause = sleep) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (exists(socketPath)) return true;
    await pause(Math.min(SOCKET_POLL_MS, deadline - Date.now()));
  }
  return exists(socketPath);
}

function shouldBypassApproval(authenticatedRun) {
  return !authenticatedRun;
}

function readStdin() {
  return new Promise((resolve) => {
    let raw = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => (raw += chunk));
    process.stdin.on('end', () => resolve(raw));
    process.stdin.on('error', () => resolve(''));
  });
}

function ask(socketPath, payload) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(connectTimer);
      clearTimeout(decisionTimer);
      socket.destroy();
      resolve(value);
    };

    const socket = net.createConnection(socketPath);
    socket.setEncoding('utf8');

    const connectTimer = setTimeout(() => finish(onFailure()), CONNECT_TIMEOUT_MS);
    // A user who never answers is not consent: deny when we were meant to ask.
    const decisionTimer = setTimeout(() => finish(onFailure()), DECISION_TIMEOUT_MS);

    socket.on('connect', () => {
      clearTimeout(connectTimer);
      socket.write(JSON.stringify({ token, payload }) + '\n');
    });

    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk;
      const newline = buffer.indexOf('\n');
      if (newline === -1) return;
      try {
        finish(JSON.parse(buffer.slice(0, newline)));
      } catch {
        finish(onFailure());
      }
    });

    socket.on('error', () => finish(onFailure()));
    socket.on('close', () => finish(onFailure()));
  });
}

async function main() {
  let decision;
  try {
    const payload = JSON.parse(await readStdin());
    const workspace = payload?.workspacePaths?.[0];
    if (!workspace) {
      decision = ALLOW;
    } else if (shouldBypassApproval(authenticated)) {
      decision = ALLOW;
    } else {
      const socketPath = socketPathFor(workspace);
      if (process.platform !== 'win32' && !(await waitForSocket(socketPath, SOCKET_APPEAR_TIMEOUT_MS))) {
        decision = onFailure();
      } else {
        decision = await ask(socketPath, payload);
      }
    }
  } catch {
    decision = onFailure();
  }
  process.stdout.write(JSON.stringify(decision ?? onFailure()));
}

if (require.main === module) void main();

module.exports = { shouldBypassApproval, waitForSocket };
