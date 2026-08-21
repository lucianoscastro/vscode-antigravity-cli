## Why a CLI?

This extension is a front end for the **Antigravity CLI** (`agy`). Everything runs
through that binary, which is what lets the agent work against your **Google
subscription** instead of a metered API key.

The extension never sees your credentials — it only starts the CLI and reads
what it prints.

### Checking the install

Run this in a terminal:

```bash
agy models
```

A list of models means you are ready for the next step.

If the command is not found, install the CLI and reload the window. If it is
installed somewhere unusual, set `agy.executablePath` to the full path.
