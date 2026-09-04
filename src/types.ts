/** Shape of the NDJSON emitted by `agy -p --output-format stream-json`. */

export interface Usage {
  input_tokens?: number;
  output_tokens?: number;
  thinking_tokens?: number;
  cache_read_tokens?: number;
  total_tokens?: number;
}

export interface ToolInfo {
  name?: string;
  parameters?: Record<string, unknown>;
  error?: { type?: string; message?: string };
}

export type StepState = 'ACTIVE' | 'DONE' | 'ERROR' | 'WAITING_FOR_USER';

export interface StepUpdate {
  conversation_id: string;
  step_index: number;
  state: StepState;
  step_type: 'user_input' | 'agent_response' | 'tool' | 'checkpoint' | 'unknown' | string;
  text_delta?: string;
  thinking?: string;
  tool_name?: string;
  tool_info?: ToolInfo;
  duration_seconds?: number;
  usage?: Usage;
}

export interface InitInfo {
  model?: string;
  cwd?: string;
  tools?: string[];
}

export interface RunResult {
  conversation_id: string;
  status: 'SUCCESS' | 'ERROR' | string;
  response?: string;
  error?: string;
  duration_seconds?: number;
  num_turns?: number;
  usage?: Usage;
}

export type StreamEvent =
  | { event: 'init'; conversation_id: string; init: InitInfo }
  | { event: 'step_update'; step_update: StepUpdate }
  | { event: 'result'; result: RunResult };

/** A tool call the CLI blocked because headless mode cannot prompt for approval. */
export interface DeniedTool {
  toolName: string;
  /** Rule to add under permissions.allow, e.g. `command(npm)`. */
  rule: string;
  /** Human-readable description of what was blocked. */
  detail: string;
}
