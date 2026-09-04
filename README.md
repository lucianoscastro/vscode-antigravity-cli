# Antigravity for VS Code

Runs the Antigravity CLI (`agy`) inside VS Code as a chat panel, using the Google
account you already logged in with — no API key, no per-token billing.

Built by LZC Software. Unofficial, MIT-licensed, and not affiliated with or
endorsed by Google — "Antigravity" and the Antigravity mark belong to Google.

## Requirements

- The `agy` CLI, authenticated once interactively (`agy` in a terminal, then sign in).
  Credentials are cached in `~/.gemini/oauth_creds.json`; the extension never reads
  or handles them, it only invokes the CLI.
- VS Code 1.94+.

## Install

```bash
npm install
npm run build
npm run package          # produces agy-vscode-0.1.0.vsix
code --install-extension agy-vscode-0.1.0.vsix
```

## Usage

The composer mirrors the Antigravity IDE: one input with the model picker, an
add-context button, and inline menus.

| Action | How |
|---|---|
| Open the panel | Antigravity icon in the secondary side bar (`Ctrl+Alt+B`), or `Ctrl+Escape` |
| Send a message | `Enter` (`Shift+Enter` for a newline) |
| Slash commands and skills | Type `/` — filters the CLI's real commands and skills |
| Mention a file | Type `@` — filters workspace files |
| Add context menu | `+` (Media / Mentions / Actions) |
| Select model | Click the model name, or `Ctrl+/` |
| Navigate a menu | `↑` `↓`, `Enter` or `Tab` to pick, `Esc` to close |
| New conversation | `+` in the view title bar, or `Ctrl+Alt+N` |
| Conversation history | `⟲` in the view title bar, or `Antigravity: Conversation History` |
| Reference the current selection | `Alt+K`, then paste into the input |
| Continue in a real terminal | `Antigravity: Open in Terminal` |

History is kept per workspace (last 50 conversations) and resuming one continues
it on the CLI through its `conversation_id`. Blank conversations are not saved.
Clear it with `Antigravity: Clear Conversation History`.

Model names, slash commands, and skills all come from the CLI itself
(`agy models`, `/help`, `/skills`) rather than a hardcoded list, so they stay
correct as the CLI changes. Those queries cost no quota.

The active file, your selection, and the file's errors and warnings are sent along
with each message. Turn diagnostics off with `agy.includeDiagnostics`.

## Permissions

Headless mode cannot show the CLI's own approval prompt, so a tool that needs
permission is auto-denied and the run ends. When that happens the panel shows what
was blocked and an **Allow … and retry** button, which:

1. appends the rule (e.g. `command(npm)`) to `permissions.allow` in
   `~/.gemini/antigravity-cli/settings.json`, preserving everything else in the file;
2. re-runs your last message on the same conversation via `--conversation <id>`.

Review or revoke rules with `Antigravity: Manage Permissions`. Setting
`agy.permissionMode` to `skip` passes `--dangerously-skip-permissions` instead,
which lets the agent run anything without asking.

File edits are the exception: the CLI's own default mode (`request-review`)
stops before every write for a review it cannot show headlessly, so each new
file would need its own `write_file(...)` rule. `agy.mode` therefore defaults to
`accept-edits`, which leaves shell commands gated but lets edits through — use
`agy.editReview` when you want to see them first.

## Settings

| Setting | Default | Purpose |
|---|---|---|
| `agy.executablePath` | auto | Path to `agy` (PATH, then `~/.local/bin/agy`) |
| `agy.model` | CLI default | e.g. `gemini-3.1-pro-high`, `claude-sonnet-4-6` |
| `agy.effort` | CLI default | `low` / `medium` / `high` |
| `agy.mode` | `accept-edits` | `plan` / `accept-edits` / empty for the CLI default |
| `agy.permissionMode` | `approve` | `approve` or `skip` |
| `agy.sandbox` | `false` | Run with terminal restrictions |
| `agy.includeDiagnostics` | `true` | Send errors/warnings for the active file |
| `agy.printTimeoutMinutes` | `30` | Per-run timeout |
| `agy.environmentVariables` | `{}` | Extra env vars for the CLI process |

## Known limits

These come from the CLI's headless mode, not from the extension:

- **Streaming is chunked, not token-by-token.** `agy -p` emits an agent reply as
  a few incremental `text_delta` slices sharing one step index; the extension
  merges them into a single message. Tool calls appear live as they run.
- **No mid-run approval.** The CLI cannot prompt in headless mode, so approving a
  tool means re-running the turn (the conversation is preserved, so no context
  is lost).
- **Stream events arrive after the fact.** The CLI announces a write *after* it
  lands on disk. Edit review works around this with a `PreToolUse` hook rather
  than the event stream — see "Reviewing edits before they apply".
- **Dictation depends on your VS Code build.** Electron ships the Web Speech
  interface without the key its recogniser calls out to, so the microphone may
  report a `network` error; the panel then points at VS Code's own dictation.

## Reviewing edits before they apply

Run `Antigravity: Enable Edit Review`. From then on the agent pauses before
writing any file: VS Code opens a diff of the proposed content and asks you to
Apply or Reject. Rejecting blocks the write — the file is never touched.

This uses the CLI's `PreToolUse` lifecycle hook, not the event stream. The hook
runs a small bridge that hands the tool call to this extension over a
per-workspace unix socket and returns your answer to the CLI.

- The hook is installed in `~/.gemini/config/hooks.json` (machine-local), so
  your repositories stay clean. Existing hooks in that file are preserved.
- **It fails open.** When no VS Code window is listening — a plain `agy` run in
  a terminal, or the extension being disabled — the bridge answers `allow`
  immediately, so the CLI behaves exactly as it did before.
- `Antigravity: Disable Edit Review` removes only our entry.

Note that `replace_file_content` describes an edit rather than carrying the full
file, so those show a confirmation with the file open instead of a diff.

## Reviewing changes after a run

When a run finishes, the panel lists every file the agent wrote, with **Diff**
and **Revert** per file. Diff opens VS Code's native HEAD-vs-working-tree view;
Revert restores the file with `git checkout --`, or moves a newly created file
to the trash after confirming.

This is git-backed on purpose: since the write has already happened by the time
the extension hears about it, git's committed state is the only reliable
baseline. In a workspace without git the files are still listed, but Diff just
opens them and Revert explains there is nothing to restore from — commit before
a large agent run if you want an undo.

## Development

```bash
npm run watch      # tsc in watch mode
npm test           # builds, then runs the unit tests against dist/
npm run typecheck
```

Press `F5` in VS Code to launch an Extension Development Host.

**Bump the version before reinstalling.** The extension folder is named after
the version (`luciano.agy-vscode-0.1.2/`), so reinstalling the same version
reuses the same paths and VS Code keeps serving the cached `icon.svg` and
webview assets — Reload Window is not enough, since the cache lives in the main
process. `npm version patch --no-git-tag-version` before `npm run package`
avoids chasing changes that already shipped.

To check webview styling without reloading the window, render it in headless
Chrome — this is how the send/stop buttons were caught losing their background
to the more specific `#bar button` rule:

```bash
google-chrome --headless --screenshot=out.png --window-size=460,190 preview.html
```
