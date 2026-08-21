import { spawn } from 'node:child_process';

export interface MenuItem {
  name: string;
  description: string;
  kind: 'command' | 'skill';
}

/**
 * Ask the CLI for a read-only slash command's structured payload. These answer
 * without starting an agent turn, so they cost no quota.
 */
function querySlashCommand(cliPath: string, command: string, timeoutMs = 30_000): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const child = spawn(cliPath, ['-p', command, '--output-format', 'json'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`\`${command}\` timed out`));
    }, timeoutMs);

    let stdout = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (c: string) => (stdout += c));
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', () => {
      clearTimeout(timer);
      try {
        resolve(JSON.parse(stdout));
      } catch {
        reject(new Error(`\`${command}\` returned no JSON`));
      }
    });
  });
}

/**
 * Quota left on the subscription, as a one-line summary such as
 * `Gemini 98% weekly · 95% 5h`. This is what actually limits usage — the G1
 * credit balance is a separate, usually-zero pool.
 *
 * `/usage` answers as tab-separated records: group, limit name, percent, reset.
 */
export async function quotaSummary(cliPath: string): Promise<string | undefined> {
  try {
    const payload = await querySlashCommand(cliPath, '/usage');
    const response = (payload as { response?: string })?.response ?? '';

    const rows = response
      .split('\n')
      .map((line) => line.split('\t').map((c) => c.trim()))
      .filter((cells) => cells.length >= 3 && cells[2].endsWith('%'));
    if (rows.length === 0) return undefined;

    // Keep it to the group the current model belongs to most of the time.
    const gemini = rows.filter((r) => /gemini/i.test(r[0]));
    const chosen = gemini.length > 0 ? gemini : rows;
    const label = chosen[0][0];
    const parts = chosen.map((r) => `${r[2]} ${/five/i.test(r[1]) ? '5h' : 'weekly'}`);
    return `${label}: ${parts.join(' · ')}`;
  } catch {
    return undefined;
  }
}

/** First line only: skill descriptions are whole paragraphs. */
function firstLine(text: string): string {
  const line = (text ?? '').split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  return line.length > 120 ? line.slice(0, 117) + '...' : line;
}

function extract(payload: unknown, key: string): Array<Record<string, unknown>> {
  const data = (payload as { command?: { data?: Record<string, unknown> } })?.command?.data;
  const list = data?.[key];
  return Array.isArray(list) ? (list as Array<Record<string, unknown>>) : [];
}

/** Slash commands and skills, in the order the `/` menu should list them. */
export async function loadMenuItems(cliPath: string): Promise<MenuItem[]> {
  const [help, skills] = await Promise.allSettled([
    querySlashCommand(cliPath, '/help'),
    querySlashCommand(cliPath, '/skills'),
  ]);

  const items: MenuItem[] = [];

  if (help.status === 'fulfilled') {
    for (const command of extract(help.value, 'commands')) {
      items.push({
        name: String(command.name ?? ''),
        description: firstLine(String(command.description ?? '')),
        kind: 'command',
      });
    }
  }

  if (skills.status === 'fulfilled') {
    for (const skill of extract(skills.value, 'skills')) {
      items.push({
        name: String(skill.name ?? ''),
        description: firstLine(String(skill.description ?? '')),
        kind: 'skill',
      });
    }
  }

  return items.filter((item) => item.name);
}
