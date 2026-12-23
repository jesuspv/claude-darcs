import { describe, expect, test } from 'claude-code/testing'

import { changesOf, countsOf, hunksOf } from '../hooks/whatsnew'

// Recorded from darcs 2.18.5: a modify, a move with an edit, an add, a remove,
// a binary, a path with spaces and an untracked file.
const SUMMARY = ` ./old.txt -> ./new.txt
A ./added.txt
M ./bin.dat
M ./d x/sp ace.txt +1
M ./f.txt -1 +2
R ./gone.txt
M ./new.txt +1
a ./dir/
a ./dir/u.txt
a ./untracked.txt
`

const FULL = `move ./old.txt ./new.txt
addfile ./added.txt
hunk ./added.txt 1
+added
binary ./bin.dat
hunk ./d x/sp ace.txt 2
+more
hunk ./f.txt 2
-b
+B
hunk ./f.txt 4
+d
hunk ./gone.txt 1
-del
rmfile ./gone.txt
hunk ./new.txt 2
+y
`

const ok = (stdout: string, exitCode = 0) => ({
  value: {
    exitCode,
    stdout,
    stderr: '',
    isStdoutTruncated: false,
    isStderrTruncated: false,
  },
})

const stat = (kind: 'file' | 'dir', more: object = {}) => ({
  value: { kind, size: 9, mtimeMs: 5, isLink: false, ...more },
})

// a darcs repository at /r; every other path is absent
const REPO: Record<string, 'file' | 'dir'> = {
  '/r/_darcs': 'dir',
  '/r/_darcs/hashed_inventory': 'file',
}

const statRepo = (_: unknown, e: { path: string }) => {
  const kind = REPO[e.path]

  if (!kind) throw new Error('ENOENT')

  return stat(kind)
}

describe('register', () => {
  test('whatsnew parses into files, moves and counts', () => {
    const changes = changesOf(SUMMARY)
    const counts = countsOf(FULL)

    expect(changes.map(change => [change.path, change.kind])).toEqual([
      ['added.txt', 'A'],
      ['bin.dat', 'M'],
      ['d x/sp ace.txt', 'M'],
      ['dir/u.txt', 'a'],
      ['f.txt', 'M'],
      ['gone.txt', 'R'],
      ['new.txt', 'M'],
      ['untracked.txt', 'a'],
    ])
    expect(changes.find(c => c.path === 'new.txt')?.renamedFrom).toBe('old.txt')
    expect(counts.get('f.txt')).toEqual({ added: 2, removed: 1, isBinary: false })
    expect(counts.get('gone.txt')).toEqual({ added: 0, removed: 1, isBinary: false })
    expect(counts.get('bin.dat')?.isBinary).toBe(true)
    expect(counts.get('d x/sp ace.txt')?.added).toBe(1)
  })

  test('a file in a moved folder keeps its recorded name', () => {
    expect(changesOf(' ./a -> ./b\nM ./-notes.txt +1\nM ./b/x.txt +1\n')).toEqual([
      { path: '-notes.txt', renamedFrom: null, kind: 'M' },
      { path: 'b', renamedFrom: 'a', kind: 'move' },
      { path: 'b/x.txt', renamedFrom: 'a/x.txt', kind: 'M' },
    ])
  })

  test('hunks start at the first @@', () => {
    expect(hunksOf('--- /dev/fd/63\t2026\n+++ f.txt\t2026\n@@ -1 +1,2 @@\n a\n+b\n')).toBe(
      '@@ -1 +1,2 @@\n a\n+b',
    )
    expect(hunksOf('')).toBe('')
  })

  test('detect claims a darcs repository without running darcs', async ($, on) => {
    on('vcs.detect', () => null)
    on('fs.stat', statRepo)

    expect(await $.vcs.detect({ path: '/r/sub' })).toEqual({
      vcs: 'darcs',
      root: '/r',
      mainRoot: '/r',
      revision: '5-9',
      branch: null,
      defaultBranch: null,
      remote: null,
    })
    expect(await $.vcs.detect({ path: '/elsewhere' })).toBeNull()
  })

  test('a git checkout nested in the repository keeps its folder', async ($, on) => {
    const git = {
      vcs: 'git',
      root: '/home/j/r/sub',
      mainRoot: '/home/j/r/sub',
      revision: 'h',
      branch: 'main',
      defaultBranch: 'main',
      remote: null,
    }
    on('vcs.detect', () => git)
    on('fs.stat', (_, e) => {
      if (e.path === '/home/j/r/_darcs') return stat('dir')
      if (e.resolve) {
        return stat('dir', { realPath: e.path.replace('/home/j', '/media/j') })
      }

      throw new Error('ENOENT')
    })

    expect(await $.vcs.detect({ path: '/home/j/r/sub' })).toEqual(git)
  })

  test('a moved folder is listed by its files alone', async ($, on) => {
    on('fs.stat', (_, e) => (e.path === '/r/b' ? stat('dir') : statRepo(_, e)))
    on('process.run', (_, e) =>
      e.argv.includes('--summary')
        ? ok(' ./a -> ./b\nM ./b/x.txt +1\n')
        : ok('hunk ./b/x.txt 3\n+3\n'),
    )

    const answer = await $.vcs.diff({
      path: '/r',
      vcs: 'darcs',
      base: 'head',
      isStatOnly: true,
    })

    expect(answer.files?.map(f => [f.path, f.renamedFrom])).toEqual([
      ['b/x.txt', 'a/x.txt'],
    ])
  })

  test('a darcs that times out answers unknown', async ($, on) => {
    on('fs.stat', statRepo)
    on('process.run', () => {
      throw new Error('timed out')
    })

    const answer = await $.vcs.diff({ path: '/r', vcs: 'darcs', base: 'head' })

    expect(answer.unknown).toContain('darcs did not answer')
  })

  test('diff answers stats with darcs alone', async ($, on) => {
    const ran: string[][] = []
    on('fs.stat', statRepo)
    on('process.run', (_, e) => {
      ran.push([...e.argv])
      expect(e.init?.cwd).toBe('/r')

      return ok(e.argv.includes('--summary') ? SUMMARY : FULL)
    })

    const answer = await $.vcs.diff({
      path: '/r',
      vcs: 'darcs',
      base: 'head',
      isStatOnly: true,
    })

    expect(answer.files?.length).toBe(8)
    expect(answer.files?.find(f => f.path === 'f.txt')).toMatchObject({
      added: 2,
      removed: 1,
    })
    expect(answer.files?.every(f => f.patch === undefined)).toBe(true)
    expect(ran.map(argv => argv[0])).toEqual(['darcs', 'darcs'])
  })

  test('diff answers hunks for the paths asked', async ($, on) => {
    const ran: string[][] = []
    on('fs.stat', statRepo)
    on('process.run', (_, e) => {
      ran.push([...e.argv])

      if (e.argv.includes('--summary')) {
        return ok(' ./old.txt -> ./new.txt\nM ./new.txt +1\n')
      }

      if (e.argv.includes('whatsnew')) {
        return ok('move ./old.txt ./new.txt\nhunk ./new.txt 2\n+y\n')
      }

      return ok('--- a\n+++ b\n@@ -1 +1,2 @@\n x\n+y\n')
    })

    const answer = await $.vcs.diff({
      path: '/r',
      vcs: 'darcs',
      base: 'head',
      paths: ['new.txt'],
    })

    expect(ran[0]?.slice(-2)).toEqual(['--', 'new.txt'])
    expect(ran.find(argv => argv[0] === 'bash')?.slice(-2)).toEqual([
      'old.txt',
      'new.txt',
    ])
    expect(answer.files).toEqual([
      {
        path: 'new.txt',
        renamedFrom: 'old.txt',
        added: 1,
        removed: 0,
        isBinary: false,
        isUntracked: false,
        patch: '@@ -1 +1,2 @@\n x\n+y',
      },
    ])
  })

  test('status lists the unrecorded changes, a move as both names', async ($, on) => {
    on('fs.stat', statRepo)
    on('process.run', (_, e) => {
      expect(e.argv).toContain('--look-for-adds')

      return ok(SUMMARY)
    })

    const answer = await $.vcs.status({ path: '/r/sub', vcs: 'darcs' })

    expect(answer.changes?.map(c => [c.path, c.state])).toEqual([
      ['added.txt', 'added'],
      ['bin.dat', 'modified'],
      ['d x/sp ace.txt', 'modified'],
      ['dir/u.txt', 'untracked'],
      ['f.txt', 'modified'],
      ['gone.txt', 'deleted'],
      ['old.txt', 'deleted'],
      ['new.txt', 'added'],
      ['untracked.txt', 'untracked'],
    ])
  })

  test('status in a moved folder: what was removed or added there', async ($, on) => {
    on('fs.stat', statRepo)
    on('process.run', () => ok(' ./a -> ./b\nA ./b/q\nR ./b/x\n'))

    const answer = await $.vcs.status({ path: '/r', vcs: 'darcs' })

    expect(answer.changes?.map(c => [c.path, c.state])).toEqual([
      ['a', 'deleted'],
      ['b', 'added'],
      ['b/q', 'added'],
      ['a/x', 'deleted'],
    ])
  })

  test('status is empty with no changes, unknown when darcs fails', async ($, on) => {
    let exitCode = 1
    on('fs.stat', statRepo)
    on('process.run', () => ok('No changes!\n', exitCode))

    expect(await $.vcs.status({ path: '/r', vcs: 'darcs' })).toEqual({
      changes: [],
      unpublished: 0,
    })
    exitCode = 2
    expect(
      (await $.vcs.status({ path: '/r', vcs: 'darcs' })).unknown,
    ).toContain('darcs failed')
  })

  test('Bash explains darcs in a darcs repository alone', async ($, on) => {
    let root: 'dir' | null = 'dir'
    on('vcs.detect', () => null)
    on('fs.stat', (_, e) => {
      if (root && e.path.endsWith('/_darcs')) return stat(root)

      throw new Error('ENOENT')
    })
    on('tool.describe', (_, e) => ({ description: e.description }))
    const describeBash = () =>
      $.tool.describe({
        tool: 'Bash',
        description: 'Runs bash.',
        provider: { plugin: 'engine', tier: 'core' },
      })

    const { description } = await describeBash()

    expect(description).toContain('Runs bash.\n\n# Version control with darcs')
    root = null
    expect((await describeBash()).description).toBe('Runs bash.')
  })

  test('no paths asked is no files, and no mainline is unknown', async $ => {
    expect(
      await $.vcs.diff({ path: '/r', vcs: 'darcs', base: 'head', paths: [] }),
    ).toEqual({ base: 'recorded', files: [] })
    expect(
      await $.vcs.diff({ path: '/r', vcs: 'darcs', base: 'default' }),
    ).toEqual({ unknown: 'darcs has no mainline branch' })
  })
})
