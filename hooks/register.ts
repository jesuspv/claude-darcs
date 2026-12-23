import type {
  EngineInterface,
  Register,
  VcsChange,
  VcsDiffFile,
} from 'claude-code'

import { INSTRUCTIONS } from './instructions'
import { changesOf, countsOf, DIFF_SCRIPT, hunksOf } from './whatsnew'

const TIMEOUT_MS = 60_000

// darcs show contents processes at once, on a small machine
const DIFF_JOBS = 4

// diff's own messages in English, whatever the person's locale
const ENV = { LC_ALL: 'C' }

const STATES = {
  A: 'added',
  M: 'modified',
  R: 'deleted',
  a: 'untracked',
  move: 'modified',
} as const

const kindOf = ($: EngineInterface, path: string) =>
  $.fs.stat(path).then(
    found => found.kind,
    () => null,
  )

/**
 * The darcs repository holding a folder: the nearest one up with `_darcs`,
 * found without starting darcs, as the pane polls this every few seconds.
 */
async function rootOf($: EngineInterface, path: string): Promise<string | null> {
  for (let dir = path; ; dir = dir.replace(/\/[^/]*$/, '') || '/') {
    if ((await kindOf($, `${dir}/_darcs`)) === 'dir') {
      return dir
    }

    if (dir === '/') {
      return null
    }
  }
}

// The same folder spelled through a symlink or not compares equal
const realPathOf = ($: EngineInterface, path: string) =>
  $.fs.stat(path, { resolve: true }).then(
    found => found.realPath ?? path,
    () => path,
  )

async function mapLimited<T, R>(
  items: readonly T[],
  jobs: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = []
  let next = 0

  await Promise.all(
    Array.from({ length: Math.min(jobs, items.length) }, async () => {
      while (next < items.length) {
        const index = next++

        out[index] = await fn(items[index] as T)
      }
    }),
  )

  return out
}

export const register: Register = on => {
  on('vcs.detect', async ($, e, next) => {
    const [below, root] = await Promise.all([next(e), rootOf($, e.path)])

    if (root === null) {
      return below
    }

    // a copy nested inside ours (say a git checkout) governs its folder
    if (below) {
      const [ours, theirs] = await Promise.all([
        realPathOf($, root),
        realPathOf($, below.root),
      ])

      if (theirs.startsWith(`${ours}/`)) {
        return below
      }
    }

    // rewritten on every record, unrecord or pull: the pane's poll key
    const inventory = await $.fs
      .stat(`${root}/_darcs/hashed_inventory`)
      .catch(() => null)

    return {
      vcs: 'darcs',
      root,
      mainRoot: root,
      revision: inventory ? `${inventory.mtimeMs}-${inventory.size}` : null,
      branch: null,
      defaultBranch: null,
      remote: null,
    }
  })

  on('vcs.diff', { vcs: 'darcs' }, async ($, e) => {
    if (e.base === 'default') {
      return { unknown: 'darcs has no mainline branch' }
    }

    if (e.paths?.length === 0) {
      return { base: 'recorded', files: [] }
    }

    const root = await rootOf($, e.path)

    if (root === null) {
      return { unknown: `no darcs repository at ${e.path}` }
    }

    // darcs takes either name of a move, relative to the cwd
    const asked = e.paths?.some(path => path === '' || path === '.')
      ? []
      : ['--', ...(e.paths ?? [])]
    const run = (argv: string[]) =>
      $.process.run(argv, { cwd: root, env: ENV, timeoutMs: TIMEOUT_MS })

    try {
      // exit 1 is "No changes!"; untracked files only on a whole-copy ask
      const [summary, full] = await Promise.all([
        run([
          'darcs',
          'whatsnew',
          '--summary',
          e.paths ? '--no-look-for-adds' : '--look-for-adds',
          ...asked,
        ]),
        run([
          'darcs',
          'whatsnew',
          '--no-summary',
          '--no-unified',
          '--no-look-for-adds',
          ...asked,
        ]),
      ])
      const failed = [summary, full].find(one => one.exitCode > 1)

      if (failed) {
        return { unknown: `darcs failed: ${failed.stderr.trim()}` }
      }

      if (summary.isStdoutTruncated || full.isStdoutTruncated) {
        return { unknown: 'too many darcs changes to list' }
      }

      const counts = countsOf(full.stdout)
      const changes = (
        await Promise.all(
          changesOf(summary.stdout).map(async change =>
            change.kind === 'move' &&
            (await kindOf($, `${root}/${change.path}`)) === 'dir'
              ? null
              : change,
          ),
        )
      ).filter(change => change !== null)

      const files = await mapLimited(
        changes,
        e.isStatOnly ? Infinity : DIFF_JOBS,
        async (change): Promise<VcsDiffFile> => {
          const count = counts.get(change.path)
          const file = {
            path: change.path,
            renamedFrom: change.renamedFrom,
            added: count?.added ?? 0,
            removed: count?.removed ?? 0,
            isBinary: count?.isBinary ?? false,
            isUntracked: change.kind === 'a',
          }

          if (e.isStatOnly || file.isUntracked || file.isBinary) {
            return file
          }

          const diffed = await run([
            'bash',
            '-c',
            DIFF_SCRIPT,
            'diff',
            change.kind === 'A' ? '' : (change.renamedFrom ?? change.path),
            change.kind === 'R' ? '' : change.path,
          ])

          // a diff cut at 4 MiB would show as whole: give none instead
          return diffed.exitCode === 0 && !diffed.isStdoutTruncated
            ? { ...file, patch: hunksOf(diffed.stdout) }
            : file
        },
      )

      return { base: 'recorded', files }
    } catch (error) {
      return {
        unknown: `darcs did not answer: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  })

  // the model's list of changes as a conversation starts
  on('vcs.status', { vcs: 'darcs' }, async ($, e, next) => {
    // a named copy is one made by vcs.isolate, which this mod does not answer
    if (e.name !== undefined) {
      return next(e)
    }

    const root = await rootOf($, e.path)

    if (root === null) {
      return { unknown: `no darcs repository at ${e.path}` }
    }

    try {
      const summary = await $.process.run(
        ['darcs', 'whatsnew', '--summary', '--look-for-adds'],
        { cwd: root, env: ENV, timeoutMs: TIMEOUT_MS },
      )

      // exit 1 is "No changes!"
      if (summary.exitCode > 1) {
        return { unknown: `darcs failed: ${summary.stderr.trim()}` }
      }

      if (summary.isStdoutTruncated) {
        return { unknown: 'too many darcs changes to list' }
      }

      return {
        changes: changesOf(summary.stdout).flatMap((change): VcsChange[] =>
          change.renamedFrom === null
            ? [{ path: change.path, state: STATES[change.kind] }]
            : [
                { path: change.renamedFrom, state: 'deleted' },
                // removed from a folder that moved: under no name now
                ...(change.kind === 'R'
                  ? []
                  : [{ path: change.path, state: 'added' } as const]),
              ],
        ),
        // shortcut: not counted, as nothing removes this copy; once vcs.isolate
        // makes copies, count the patches the repository they came from lacks
        unpublished: 0,
      }
    } catch (error) {
      return {
        unknown: `darcs did not answer: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  })

  on('tool.describe', { tool: 'Bash' }, async ($, e, next) => {
    const described = await next(e)
    const copy = await $.vcs.detect({ path: '.' })

    return copy?.vcs === 'darcs'
      ? {
          ...described,
          description: `${described.description}\n\n${INSTRUCTIONS}`,
        }
      : described
  })
}
