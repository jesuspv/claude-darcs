import type { EngineInterface, VcsChange } from 'claude-code'

import { whatsnew } from './repository'
import { changesOf } from './whatsnew'

const STATES = {
  A: 'added',
  M: 'modified',
  R: 'deleted',
  a: 'untracked',
  move: 'modified',
} as const

const UNTRACKED_FOLDER = /^a!? \.\/.+\/$/

/**
 * The unrecorded changes, untracked files included. `isClean` is darcs' own
 * word, as it also has changes that are not to files, such as to a preference;
 * untracked folders alone, empty or with ignored files, are clean too.
 */
export async function unrecordedOf($: EngineInterface, root: string) {
  const summary = await whatsnew($, root, ['--summary', '--look-for-adds'])
  const changes = changesOf(summary.stdout).flatMap((change): VcsChange[] =>
    change.renamedFrom === null
      ? [{ path: change.path, state: STATES[change.kind] }]
      : [
          { path: change.renamedFrom, state: 'deleted' },
          // removed from a folder that moved: under no name now
          ...(change.kind === 'R'
            ? []
            : [{ path: change.path, state: 'added' } as const]),
        ],
  )

  const lines = summary.stdout.split('\n').filter(Boolean)

  return {
    changes,
    isClean:
      summary.exitCode === 1 ||
      (lines.length > 0 && lines.every(line => UNTRACKED_FOLDER.test(line))),
  }
}
