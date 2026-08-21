## Two ways to keep control of edits

### After the fact (default)

The agent writes files directly. When the run finishes, the panel lists every
file it touched:

```
2 files changed
  config.py     [Diff] [Revert]
  extra.py      [Diff] [Revert]
```

**Revert** restores the file from git, so commit before a large run if you want
a clean undo.

### Before the fact (Edit review)

Turn on `agy.editReview` and the agent pauses before each write. VS Code opens a
diff of the proposed content and asks:

> **Apply this edit?**
> write_to_file on src/auth.ts. The diff is open for review.

Rejecting blocks the write entirely. The dialog also warns when an edit touches
`.git/`, `.env`, lockfiles, anything outside the workspace, or a file with
unsaved changes in your editor.

There is also **plan mode** (`agy.mode`), where the agent explains what it would
do and writes nothing at all.
