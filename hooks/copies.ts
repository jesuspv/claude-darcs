/**
 * Working copies for agents and `--worktree` sessions: each a `darcs clone` of
 * the recorded state, under ~/.local/state/claude-darcs/<repository>/<name>.
 */
import type {
  EngineInterface,
  VcsChange,
  VcsIsolateInput,
  VcsIsolateResult,
  VcsListedCopy,
  VcsReleaseInput,
  VcsReleaseResult,
  VcsWorkingCopy,
} from 'claude-code'

import { kindOf, messageOf, realPathOf, run, runOk } from './repository'
import { unrecordedOf } from './status'

const LONG_TIMEOUT_MS = 600_000

// Written last, once the copy is whole: only a folder with it is ever removed
const MARKER = '_darcs/prefs/claude-copy.json'

// What darcs clone leaves behind: the person's ignored files, name and remote.
// `defaults` stays out, as its hooks are meant for the original.
const PREFS = ['boring', 'binaries', 'author', 'defaultrepo']

// Starts what is not a copy beside them: no name an agent gets has a plus
const ASIDE = '+'

export type Origin = {
  name: string
  // the repository cloned, maybe a copy itself, and the main one behind it
  from: string
  main: string
  // darcs' weak hash as it was made
  revision: string
}

/** Where a copy came from; null for a repository this mod did not make. */
export async function originOf(
  $: EngineInterface,
  root: string,
): Promise<Origin | null> {
  try {
    const found = JSON.parse(await $.fs.read(`${root}/${MARKER}`))

    return [found.name, found.from, found.main, found.revision].every(
      value => typeof value === 'string',
    )
      ? found
      : null
  } catch {
    return null
  }
}

async function copiesDirOf($: EngineInterface): Promise<string> {
  const home = await $.env.get('HOME')

  if (!home) {
    throw new Error('HOME is not set')
  }

  return `${await realPathOf($, home)}/.local/state/claude-darcs`
}

const flat = (path: string) => path.replaceAll('/', '+')

async function folderOf($: EngineInterface, main: string): Promise<string> {
  return `${await copiesDirOf($)}/${flat((await realPathOf($, main)).slice(1))}`
}

async function revisionOf($: EngineInterface, root: string): Promise<string> {
  const shown = await runOk($, root, ['darcs', 'show', 'repo'])
  const hash = /Weak Hash: (\w+)/.exec(shown)?.[1]

  if (hash === undefined) {
    throw new Error('darcs show repo gave no weak hash')
  }

  return hash
}

const patchesIn = (listed: string) =>
  listed.match(/^patch [0-9a-f]{40}$/gm)?.length ?? 0

/** The patches only the copy has: those its origin lacks, and suspended ones. */
async function unpublishedOf(
  $: EngineInterface,
  root: string,
  from: string,
): Promise<number> {
  const [listed, rebase] = await Promise.all([
    runOk($, root, ['darcs', 'push', '--dry-run', from]),
    run($, root, ['darcs', 'rebase', 'log']),
  ])
  const count = patchesIn(listed)

  if (count === 0 && !listed.includes('No recorded local patches to push')) {
    throw new Error('darcs push --dry-run answered something unknown')
  }

  if (rebase.exitCode === 0) {
    return count + patchesIn(rebase.stdout)
  }

  if (!`${rebase.stdout}${rebase.stderr}`.includes('No rebase in progress')) {
    throw new Error(`darcs rebase log: ${rebase.stderr.trim()}`)
  }

  return count
}

/** The patterns of the files darcs ignores in a repository, as it finds them. */
async function boringOf($: EngineInterface, root: string): Promise<RegExp[]> {
  const read = (path: string) => $.fs.read(path).catch(() => '')
  const [prefs, home] = await Promise.all([
    read(`${root}/_darcs/prefs/prefs`),
    $.env.get('HOME'),
  ])
  // a recorded preference that names a file in the repository instead
  const named = /^boringfile (.+)$/m.exec(prefs)?.[1]
  const lists = await Promise.all([
    read(`${root}/${named ?? '_darcs/prefs/boring'}`),
    home ? read(`${home}/.darcs/boring`) : '',
  ])

  return lists.join('\n').split('\n').flatMap(line => {
    try {
      return line === '' || line.startsWith('#') ? [] : [new RegExp(line)]
    } catch {
      return []
    }
  })
}

/**
 * The symbolic links in a copy, all untracked: darcs neither keeps nor lists
 * them. Those darcs is told to ignore are left out.
 */
async function linksOf(
  $: EngineInterface,
  root: string,
): Promise<VcsChange[]> {
  const argv = ['find', '.', '-path', './_darcs', '-prune', '-o', '-type', 'l']
  const found = await runOk($, root, [...argv, '-print'])

  if (found === '') {
    return []
  }

  const ignored = await boringOf($, root)

  return found
    .split('\n')
    .filter(Boolean)
    .map(path => path.slice(2))
    .filter(path => !ignored.some(pattern => pattern.test(path)))
    .map(path => ({ path, state: 'untracked' }))
}

/** All that removing a copy would lose; throws where unsure. */
export async function holdingsOf(
  $: EngineInterface,
  root: string,
  origin: Origin,
) {
  const { changes, isClean } = await unrecordedOf($, root)

  if (!isClean && changes.length === 0) {
    throw new Error('darcs has changes other than to files')
  }

  const [links, unpublished, revision] = await Promise.all([
    linksOf($, root),
    unpublishedOf($, root, origin.from),
    revisionOf($, root),
  ])

  return { changes: [...changes, ...links], unpublished, revision }
}

async function isSame($: EngineInterface, one: string, other: string) {
  return (await realPathOf($, one)) === (await realPathOf($, other))
}

/** Makes the copy at a path that is free, or leaves nothing there. */
async function cloneTo(
  $: EngineInterface,
  path: string,
  source: Omit<Origin, 'revision'>,
): Promise<string> {
  const { from } = source

  try {
    await runOk(
      $,
      from,
      [
        'darcs',
        'clone',
        '--quiet',
        '--no-set-default',
        '--set-scripts-executable',
        from,
        path,
      ],
      LONG_TIMEOUT_MS,
    )
    // a conflict left unresolved in the original is marked in the clone's files
    await runOk($, path, ['darcs', 'revert', '--all'], LONG_TIMEOUT_MS)

    for (const pref of PREFS) {
      const file = `_darcs/prefs/${pref}`

      if ((await kindOf($, `${from}/${file}`)) === 'file') {
        await $.fs.copy(`${from}/${file}`, `${path}/${file}`)
      }
    }

    const revision = await revisionOf($, path)
    const origin: Origin = { ...source, revision }

    await $.fs.write(`${path}/${MARKER}`, JSON.stringify(origin))

    return revision
  } catch (error) {
    await run($, from, ['rm', '-rf', '--', path]).catch(() => null)

    throw error
  }
}

export async function isolate(
  $: EngineInterface,
  { name }: VcsIsolateInput,
  copy: VcsWorkingCopy,
): Promise<VcsIsolateResult> {
  const from = copy.root
  const main = copy.mainRoot ?? from

  try {
    if (/^\.+$/.test(name)) {
      throw new Error(`${name} is no name for a copy`)
    }

    const folder = await folderOf($, main)
    const path = `${folder}/${flat(name)}`
    const known = await originOf($, path)

    if (known?.name === name) {
      // the repositories a+b and a/b share a folder
      if (!(await isSame($, known.main, main))) {
        throw new Error(`${path} is a copy of ${known.main}`)
      }

      return { path, vcs: 'darcs', revision: known.revision }
    }

    // one session at a time, so that a failure cleans up its own clone alone;
    // the write also makes the folder
    const lock = `${folder}/${ASIDE}lock${ASIDE}${flat(name)}`

    if (!(await $.fs.write(lock, '', { ifVersion: 0 })).isSet) {
      throw new Error(
        `another session is making it, or one was cut short: then remove ${lock}`,
      )
    }

    try {
      const kind = await kindOf($, path)

      if (kind === 'dir') {
        // rejects unless empty: darcs clone wants no folder there
        await $.fs.remove(path)
      } else if (kind !== null) {
        throw new Error(`${path} exists`)
      }

      const revision = await cloneTo($, path, { name, from, main })

      return { path, vcs: 'darcs', revision }
    } finally {
      await $.fs.remove(lock).catch(() => null)
    }
  } catch (error) {
    return { deny: `no darcs copy: ${messageOf(error)}` }
  }
}

export async function release(
  $: EngineInterface,
  e: VcsReleaseInput,
): Promise<VcsReleaseResult> {
  if ((await kindOf($, e.path)) === null) {
    return { isReleased: true }
  }

  try {
    const path = await realPathOf($, e.path)
    const origin = await originOf($, path)
    const copies = await realPathOf($, await copiesDirOf($))

    if (!origin || origin.name !== e.name || !path.startsWith(`${copies}/`)) {
      return { kept: `${path} is not a copy this mod made` }
    }

    if (!e.isDiscard) {
      const held = await holdingsOf($, path, origin)

      if (held.changes.length > 0 || held.unpublished > 0) {
        return { kept: 'it holds work its origin lacks' }
      }
    }

    // aside first: a removal cut short must not leave half a copy in its place
    const aside = path.replace(
      /[^/]*$/,
      name => `${ASIDE}removed${ASIDE}${Date.now()}${ASIDE}${name}`,
    )

    await runOk($, '/', ['mv', '--', path, aside])

    const isGone = await runOk(
      $,
      '/',
      ['rm', '-rf', '--', aside],
      LONG_TIMEOUT_MS,
    ).then(
      () => true,
      () => false,
    )

    return isGone
      ? { isReleased: true }
      : { isReleased: true, note: `could not delete all of ${aside}` }
  } catch (error) {
    return { kept: messageOf(error) }
  }
}

export async function copiesOf(
  $: EngineInterface,
  main: string,
): Promise<VcsListedCopy[]> {
  const folder = await folderOf($, main)
  const entries = await $.fs.list(folder).catch(() => [])
  const copies = await Promise.all(
    entries
      .filter(entry => !entry.name.startsWith(ASIDE))
      .map(async ({ name }): Promise<VcsListedCopy[]> => {
        const path = `${folder}/${name}`
        const origin = await originOf($, path)

        return origin && (await isSame($, origin.main, main))
          ? [{ path, vcs: 'darcs' }]
          : []
      }),
  )

  return copies.flat()
}
