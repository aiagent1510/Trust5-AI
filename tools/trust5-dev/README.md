# Trust5 dev engine / CLI

Independent, repo-local development tooling for Trust5. It builds, tests and packages the Chrome extension and provides recoverable checkpoints/rollback using Git plus local snapshots. It never pushes, never force-pushes, and does not edit protected branches.

Requires: Node.js 18+, Git, and `zip` on PATH for packaging/verify.

## Commands

Run from the repository root (or any subdirectory; the CLI finds the repo root):

```bash
node tools/trust5-dev/cli.cjs status
node tools/trust5-dev/cli.cjs checkpoint [-m "snapshot message"]
node tools/trust5-dev/cli.cjs history
node tools/trust5-dev/cli.cjs rollback --to <id> --confirm [--clean]
node tools/trust5-dev/cli.cjs verify [--project extensions/chrome] [--zip out.zip]
node tools/trust5-dev/cli.cjs package [--project extensions/chrome] [--out releases/trust5-ai-assistant-enhanced.zip]
```

Or via the tool's own package:

```bash
cd tools/trust5-dev
npm test
node cli.cjs --help
```

## Checkpoints

`checkpoint` captures the current HEAD, branch, and every modified/staged/untracked user file (excluding `.trust5/`) into `.trust5/checkpoints/<id>/files/`, plus a manifest with the base commit and a list of deletions. The snapshot is a plain file copy, so it remains recoverable even if Git history is rewritten.

`history` lists checkpoints with their HEAD, file/deletion counts, dirty flag and message.

## Rollback

`rollback --to <id> --confirm` (the `--confirm` flag is required):

1. Commits the current worktree — tracked, staged and untracked, excluding `.trust5/` — to a temporary `trust5/pre-rollback-<timestamp>` branch using a temporary Git index. The real branch, index and working tree are not switched or committed.
2. Resets the current branch to the checkpoint's base commit (`git reset --hard`).
3. Restores the snapshot files and removes paths recorded as deleted.
4. Files created after the checkpoint are left in place and reported; add `--clean` to remove them too.

Undo a rollback with `git reset --hard trust5/pre-rollback-<timestamp>` (the pre-rollback work is on that branch). Conflict resolution is the same as Git: resolve files, then `git add`/`commit`.

Rollback refuses to run when the repository has unmerged conflicts, and always refuses without `--confirm`.

## Verify / package

`verify` runs the extension regression suite, builds the extension, packages `dist/` into a ZIP and writes `.trust5/last-verify.json` with per-step results and the ZIP SHA256. It stops before building/packaging if tests fail.

`package` only zips an existing `dist/` and prints its SHA256 and size.

## Tests

```bash
node --test tools/trust5-dev/cli.test.cjs
```

The integration tests use temporary Git repositories and cover: checkpoint/restore of edits, additions and deletions; refusal without `--confirm`; preservation of pre-rollback work on the backup branch; post-checkpoint files left in place or removed with `--clean`; history/status output; and packaging with a matching SHA256.