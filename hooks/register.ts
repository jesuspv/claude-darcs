import type {
  EngineInterface,
  Register,
  VcsDiffFile,
} from 'claude-code'

import {
  copiesOf,
  holdingsOf,
  isolate,
  originOf,
  release,
} from './copies'
import { INSTRUCTIONS } from './instructions'
import {
  ENV,
  kindOf,
  messageOf,
  realPathOf,
  rootOf,
  TIMEOUT_MS,
  whatsnew,
} from './repository'
import { unrecordedOf } from './status'
import { changesOf, countsOf, DIFF_SCRIPT, hunksOf } from './whatsnew'

// darcs show contents processes at once, on a small machine
const DIFF_JOBS = 4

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

    const [inventory, origin] = await Promise.all([
      // rewritten on every record, unrecord or pull: the pane's poll key
      $.fs.stat(`${root}/_darcs/hashed_inventory`).catch(() => null),
      originOf($, root),
    ])

    return {
      vcs: 'darcs',
      root,
      mainRoot: origin?.main ?? root,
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

    try {
      // untracked files only on a whole-copy ask
      const [summary, full] = await Promise.all([
        whatsnew($, root, [
          '--summary',
          e.paths ? '--no-look-for-adds' : '--look-for-adds',
          ...asked,
        ]),
        whatsnew($, root, [
          '--no-summary',
          '--no-unified',
          '--no-look-for-adds',
          ...asked,
        ]),
      ])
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

          const diffed = await $.process.run(
            [
              'bash',
              '-c',
              DIFF_SCRIPT,
              'diff',
              change.kind === 'A' ? '' : (change.renamedFrom ?? change.path),
              change.kind === 'R' ? '' : change.path,
            ],
            { cwd: root, env: ENV, timeoutMs: TIMEOUT_MS },
          )

          // a diff cut at 4 MiB would show as whole: give none instead
          return diffed.exitCode === 0 && !diffed.isStdoutTruncated
            ? { ...file, patch: hunksOf(diffed.stdout) }
            : file
        },
      )

      return { base: 'recorded', files }
    } catch (error) {
      return { unknown: messageOf(error) }
    }
  })

  // asked as a conversation starts, and of a copy before it is removed
  on('vcs.status', { vcs: 'darcs' }, async ($, e) => {
    const root = await rootOf($, e.path)

    if (root === null) {
      return { unknown: `no darcs repository at ${e.path}` }
    }

    try {
      if (e.name === undefined) {
        const { changes } = await unrecordedOf($, root)

        // not counted: nothing removes a copy on an ask without a name
        return { changes, unpublished: 0 }
      }

      const origin = await originOf($, root)

      return origin?.name === e.name
        ? await holdingsOf($, root, origin)
        : { unknown: `${root} is not the copy ${e.name}` }
    } catch (error) {
      return { unknown: messageOf(error) }
    }
  })

  on('vcs.isolate', async ($, e, next) => {
    const copy = await $.vcs.detect({ path: e.from })

    return copy?.vcs === 'darcs' ? isolate($, e, copy) : next(e)
  })

  on('vcs.release', { vcs: 'darcs' }, ($, e) => release($, e))

  on('vcs.list', async ($, e, next) => {
    const [below, copy] = await Promise.all([
      next(e),
      $.vcs.detect({ path: e.path }),
    ])

    return copy?.vcs === 'darcs'
      ? [...below, ...(await copiesOf($, copy.mainRoot ?? copy.root))]
      : below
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
