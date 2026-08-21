export interface ModelOption {
  id: string;
  /** Display name, e.g. `Gemini 3.1 Pro (High)`. */
  label: string;
  /** Flash models are tagged "Fast" in the picker. */
  fast: boolean;
}

/**
 * `agy models` prints one tab-separated `id<TAB>label` record per line when
 * stdout is not a TTY, so the CLI is the source of truth for display names.
 * Falls back to the raw id if a build ever drops the label column.
 */
export function parseModelLine(line: string): ModelOption | undefined {
  const [rawId, rawLabel] = line.split('\t');
  const id = rawId?.trim();
  if (!id) return undefined;
  return { id, label: rawLabel?.trim() || id, fast: id.includes('flash') };
}

export function parseModels(stdout: string): ModelOption[] {
  return stdout.split('\n').map(parseModelLine).filter((m): m is ModelOption => m !== undefined);
}
