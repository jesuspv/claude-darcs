/**
 * What the model reads in a darcs repository in place of the git commit steps
 * Claude Code drops there. Added to the Bash tool's description.
 */
export const INSTRUCTIONS = `# Version control with darcs

This repository is kept with darcs, not git: do not run git commands on it, nor \`git init\`. Record, amend, push or pull only when the user asks.

Commands run without a terminal, so one that stops to ask fails with "unexpected end of input". Use the flags below. Do not add \`--all\` or \`yes |\` to other commands to get past a question: with \`unrecord\` and \`obliterate\` they take every patch in the repository.

- See the unrecorded changes: \`darcs whatsnew --summary --look-for-adds\` for the files (\`a\` marks an untracked one), \`darcs whatsnew --unified -- FILE\` for the content. Exit code 1 means no changes. Avoid \`darcs diff\`: it may open the user's diff tool.
- Record: \`darcs add FILE\` for each new file, then \`darcs record --all -m "Patch name" -- FILE...\`, naming only the files you changed. For a longer message, \`--logfile MESSAGE_FILE\` in place of \`-m\`: first line the patch name, then a blank line and the description.
- Amend a patch: find its hash with \`darcs log --last 5\` (the last patch may be one that was pulled), \`darcs add FILE\` for each new file, then \`yes | darcs amend --all --hash HASH -- FILE...\`.
- Rename or move a tracked file with \`darcs mv OLD NEW\`, so its history follows.
- Push: list the patches with \`darcs push --dry-run\` first, as \`darcs push --all\` sends them all without asking. The same goes for \`darcs pull\`.
- A pull that conflicts marks the files between \`v v v v v v v\` and \`^ ^ ^ ^ ^ ^ ^\`: edit them, then record the resolution.
- Undo a record: \`darcs unrecord --all --hash HASH\`. It keeps the changes in the files. It also takes every patch that depends on that one, without asking: list them first with \`darcs obliterate --all --hash HASH --dry-run\`, which changes nothing, and if there are others, ask the user.
- An agent or session with a worktree of its own works in a darcs clone under \`~/.local/state/claude-darcs\`. It starts from the recorded patches, so it lacks the unrecorded changes. To bring its work back, run \`darcs pull --dry-run COPY\` and then \`darcs pull --all COPY\` in the original; what it left unrecorded shows with \`darcs whatsnew --summary --look-for-adds\` in the copy.
- Do not amend or unrecord a patch that was already pushed: the remote keeps the old one.
- \`darcs revert --all\` discards the unrecorded changes, and \`darcs obliterate --all --hash HASH\` a patch, every patch that depends on it, and their changes, neither asking first: run them only when the user asks for that, and show the user what \`obliterate\` lists with \`--dry-run\` before running it.`
