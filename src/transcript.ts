import { ruleForDeniedStep } from './permissions';
import type { ChatMessage } from './sessions';
import type { StepUpdate, Usage } from './types';

/** Short human label for a tool call, e.g. `run_command: npm test`. */
export function describeTool(name = 'tool', params?: Record<string, unknown>): string {
  const interesting = ['CommandLine', 'TargetFile', 'AbsolutePath', 'Query', 'Url', 'DirectoryPath'];
  for (const key of interesting) {
    const value = params?.[key];
    if (typeof value === 'string' && value.trim()) {
      const short = value.length > 80 ? value.slice(0, 77) + '...' : value;
      return `${name}: ${short}`;
    }
  }
  return name;
}

function compact(tokens: number): string {
  return tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : String(tokens);
}

/**
 * One-line token summary for a finished turn, e.g.
 * `25.1k in · 473 out · 355 thinking · 12s`. Undefined when nothing was used.
 */
export function describeUsage(usage: Usage | undefined, seconds?: number): string | undefined {
  if (!usage) return undefined;
  const parts: string[] = [];
  if (usage.input_tokens) parts.push(`${compact(usage.input_tokens)} in`);
  if (usage.output_tokens) parts.push(`${compact(usage.output_tokens)} out`);
  if (usage.thinking_tokens) parts.push(`${compact(usage.thinking_tokens)} thinking`);
  if (usage.cache_read_tokens) parts.push(`${compact(usage.cache_read_tokens)} cached`);
  if (parts.length === 0) return undefined;
  if (seconds && seconds >= 1) parts.push(`${Math.round(seconds)}s`);
  return parts.join(' · ');
}

/** File a tool touched, so the row can open it. Read or write, either way. */
export function referencedFile(params?: Record<string, unknown>): string | undefined {
  for (const key of ['TargetFile', 'AbsolutePath', 'FilePath', 'file_path']) {
    const value = params?.[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

/**
 * Fold one stream event into the transcript, mutating `messages`.
 *
 * The CLI sends a step in pieces that share a step_index: an agent reply
 * arrives as incremental text_delta slices, and a tool call as ACTIVE then
 * DONE. Both must land in a single message. step_index restarts every run,
 * so `runId` keeps turns from colliding.
 *
 * Returns true when the transcript changed.
 */
export function applyStepUpdate(messages: ChatMessage[], step: StepUpdate, runId: number): boolean {
  const stepKey = `${runId}:${step.step_index}`;
  const existing = messages.find((m) => m.stepKey === stepKey);

  if (step.step_type === 'agent_response') {
    if (!step.text_delta) return false;
    if (existing) existing.text += step.text_delta;
    else messages.push({ role: 'agent', text: step.text_delta, stepKey });
    return true;
  }

  if (step.step_type !== 'tool') return false;

  const denied = ruleForDeniedStep(step);
  if (denied) {
    messages.push({
      role: 'notice',
      text: `Blocked: \`${denied.detail}\``,
      toolName: denied.toolName,
      rule: denied.rule,
    });
    return true;
  }

  if (existing) {
    existing.state = step.state;
  } else {
    messages.push({
      role: 'tool',
      text: describeTool(step.tool_name, step.tool_info?.parameters),
      toolName: step.tool_name,
      state: step.state,
      stepKey,
      filePath: referencedFile(step.tool_info?.parameters),
    });
  }
  return true;
}
