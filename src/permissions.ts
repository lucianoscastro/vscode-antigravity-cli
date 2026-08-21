import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { DeniedTool, StepUpdate } from './types';

export const SETTINGS_PATH = join(homedir(), '.gemini', 'antigravity-cli', 'settings.json');

interface Settings {
  permissions?: { allow?: string[]; deny?: string[] };
  [key: string]: unknown;
}

/** Tools whose permission target is the executable being run. */
const COMMAND_TOOLS = new Set(['run_command', 'send_command_input', 'command_status']);

/** Tools whose permission target is a file path. */
const WRITE_TOOLS = new Set([
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
  'sed_file',
  'notebook_edit',
]);

/** Parameter keys the CLI uses for a file path, in priority order. */
const PATH_KEYS = ['TargetFile', 'AbsolutePath', 'FilePath', 'Path', 'file_path'];

function firstString(params: Record<string, unknown> | undefined, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = params?.[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

/**
 * The executable a shell command line invokes. Skips leading `VAR=value`
 * assignments so `NODE_ENV=test npm run x` maps to `npm`, not the assignment.
 */
export function commandBinary(commandLine: string): string {
  for (const token of commandLine.trim().split(/\s+/)) {
    if (!token) continue;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) continue;
    return token;
  }
  return commandLine.trim();
}

/**
 * Map a blocked tool call to the `action(target)` rule that would allow it.
 * Returns undefined when the step is not a permission denial.
 */
export function ruleForDeniedStep(step: StepUpdate): DeniedTool | undefined {
  if (step.step_type !== 'tool' || step.state !== 'ERROR') return undefined;
  const message = step.tool_info?.error?.message ?? '';
  if (!/permission/i.test(message)) return undefined;

  const toolName = step.tool_name ?? step.tool_info?.name ?? 'unknown';
  const params = step.tool_info?.parameters;

  if (COMMAND_TOOLS.has(toolName)) {
    const commandLine = firstString(params, ['CommandLine', 'Command', 'command']) ?? '';
    const binary = commandBinary(commandLine);
    return {
      toolName,
      rule: `command(${binary})`,
      detail: commandLine || binary,
    };
  }

  if (WRITE_TOOLS.has(toolName)) {
    const path = firstString(params, PATH_KEYS);
    if (path) return { toolName, rule: `write_file(${path})`, detail: path };
    return { toolName, rule: 'write_file', detail: toolName };
  }

  if (toolName === 'call_mcp_tool') {
    const server = firstString(params, ['ServerName', 'server_name', 'server']);
    const tool = firstString(params, ['ToolName', 'tool_name', 'tool']);
    if (server && tool) return { toolName, rule: `mcp(${server}/${tool})`, detail: `${server}/${tool}` };
    return { toolName, rule: 'mcp', detail: 'MCP tool' };
  }

  return { toolName, rule: toolName, detail: message.split('\n')[0] ?? toolName };
}

export function readSettings(path = SETTINGS_PATH): Settings {
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Settings;
  } catch {
    // A corrupt file must not be silently overwritten; callers surface this.
    throw new Error(`Could not parse ${path}. Fix or remove it before granting permissions.`);
  }
}

export function listAllowRules(path = SETTINGS_PATH): string[] {
  return readSettings(path).permissions?.allow ?? [];
}

/**
 * Add a rule to permissions.allow, preserving every other key in the file.
 * Returns false when the rule was already present.
 */
export function addAllowRule(rule: string, path = SETTINGS_PATH): boolean {
  const settings = readSettings(path);
  const permissions = settings.permissions ?? (settings.permissions = {});
  const allow = permissions.allow ?? (permissions.allow = []);
  if (allow.includes(rule)) return false;
  allow.push(rule);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(settings, null, 2) + '\n', 'utf8');
  return true;
}

export function removeAllowRule(rule: string, path = SETTINGS_PATH): boolean {
  const settings = readSettings(path);
  const allow = settings.permissions?.allow;
  if (!allow) return false;
  const index = allow.indexOf(rule);
  if (index === -1) return false;
  allow.splice(index, 1);
  writeFileSync(path, JSON.stringify(settings, null, 2) + '\n', 'utf8');
  return true;
}
