# claude-darcs - Darcs Support for Claude Code

A Claude Code mod that teaches Claude Code darcs. With it, `/diff` opens its
panel in a darcs repository and lists the unrecorded changes, file by file with
their hunks, as it does for git:

```
darcs whatsnew --summary --look-for-adds     the files: modified, added, removed, moved, untracked
darcs whatsnew                               lines added and removed, binaries
darcs show contents FILE | diff -U3 - FILE   each file's hunks
```

Claude Code is also told the repository is darcs, so it drops its git status
block and its git commit steps there. The mod puts darcs ones in their place:
Claude starts a conversation knowing the unrecorded changes, and how to record,
amend, move and push without a terminal.

## How it works

The mod answers four Claude Code events:

- `vcs.detect`: a folder inside a darcs repository is a `darcs` working copy.
  Its root is the nearest folder up with a `_darcs`, and its revision the date
  and size of `_darcs/hashed_inventory`, so the panel refreshes after a record,
  unrecord or pull. Neither runs darcs, as the panel asks every few seconds. A
  copy nested deeper, such as a git checkout inside the darcs repository, keeps
  the folder.
- `vcs.diff`: the changes against the recorded state, from the commands above.
  `darcs diff` is not used: it goes through the user's diff command.
- `vcs.status`: the same files, from `darcs whatsnew --summary
  --look-for-adds`, for the status Claude reads as a conversation starts. A move
  is its old name deleted and its new one added, moved folders included.
  Unpushed patches are not counted.
- `tool.describe`: in a darcs repository, the Bash tool's description ends with
  the darcs commands to use, in `hooks/instructions.ts`.

The panel's "branch" comparison base is not offered: darcs has no mainline
branch.

## Installation

At the prompt of a Claude Code terminal session:

```
/plugin install darcs --marketplace jesuspv/claude-darcs
```

Answer `y` to add the marketplace, then pick a scope. From a shell:

```
claude plugin install darcs --marketplace jesuspv/claude-darcs
```

To run it from a clone instead:

```
claude --plugin-dir path/to/claude-darcs
```

Confirm you have `bash`, `darcs` (tested with 2.18) and `diffutils` installed.

## Development

```
claude plugin validate .
claude plugin test .
```
