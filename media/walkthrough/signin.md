## Signing in

The OAuth flow belongs to the CLI, so signing in opens a terminal running `agy`
and you complete it in the browser. Credentials are cached in `~/.gemini/` and
shared with the Antigravity IDE and the Gemini CLI.

Once signed in, the status bar shows your account:

```
👤 you@gmail.com
```

### Two ways to sign out

| Action | Effect |
| --- | --- |
| **Sign out of this extension** | Disconnects VS Code only. The CLI and IDE stay signed in. |
| **Sign out of the CLI…** | Opens a terminal with `/logout` ready to run. Clears the shared credentials. |

The extension never deletes credentials on its own, because other tools rely on
the same files.
