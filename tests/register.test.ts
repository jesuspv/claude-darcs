import { describe, expect, test, type TestBody } from 'claude-code/testing'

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

    expect(answer.unknown).toBeTruthy()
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

  test('status is unknown when darcs was killed', async ($, on) => {
    on('fs.stat', statRepo)
    on('process.run', () => ok('', 1))

    expect(
      (await $.vcs.status({ path: '/r', vcs: 'darcs' })).unknown,
    ).toContain('darcs failed')
  })

  // a copy of /r as this mod makes it, in a file system of names alone
  const COPY = '/h/.local/state/claude-darcs/r/try+one'
  const MARKER = `${COPY}/_darcs/prefs/claude-copy.json`
  const ORIGIN = { name: 'try/one', from: '/r', main: '/r', revision: 'abc1' }
  const HASH = '0123456789012345678901234567890123456789'
  const NO_PATCHES = 'No recorded local patches to push!\n'

  type World = { files: Map<string, string | null>; ran: string[][] }

  // null is a folder; `answers` stands in for a command by its first words
  const worldOf = (
    on: Parameters<TestBody>[1],
    copied: boolean,
    answers: Record<string, ReturnType<typeof ok>> = {},
  ): World => {
    const files = new Map<string, string | null>([
      ['/r', null],
      ['/r/_darcs', null],
      ['/r/_darcs/prefs/boring', 'mine'],
    ])
    const ran: string[][] = []
    const clone = () => {
      files.set(COPY, null)
      files.set(`${COPY}/_darcs`, null)
    }

    if (copied) {
      clone()
      files.set(MARKER, JSON.stringify(ORIGIN))
    }

    on('vcs.detect', () => null)
    on('env.get', () => ({ value: '/h' }))
    on('fs.stat', (_, e) => {
      const found = files.get(e.path)

      if (found === undefined) throw new Error('ENOENT')

      return stat(found === null ? 'dir' : 'file')
    })
    on('fs.read', (_, e) => {
      const found = files.get(e.path)

      if (typeof found !== 'string') throw new Error('ENOENT')

      return { value: found }
    })
    on('fs.write', (_, e) => {
      const isSet = e.ifVersion !== 0 || !files.has(e.path)

      if (isSet) files.set(e.path, e.text)

      return { value: e.ifVersion === undefined ? undefined : { isSet, version: 1 } }
    })
    on('fs.remove', (_, e) => {
      files.delete(e.path)

      return { value: undefined }
    })
    on('fs.copy', (_, e) => {
      files.set(e.to, files.get(e.from) ?? null)

      return { value: undefined }
    })
    on('process.run', (_, e) => {
      ran.push([...e.argv])

      const line = e.argv.join(' ')
      const key = Object.keys(answers).find(start => line.startsWith(start))

      if (key !== undefined) return answers[key]!
      if (line.startsWith('darcs clone')) clone()
      if (line.startsWith('darcs whatsnew')) return ok('No changes!\n', 1)
      if (line.startsWith('darcs push')) return ok(NO_PATCHES)
      if (line.startsWith('darcs rebase')) return ok('No rebase in progress.', 2)
      if (line.startsWith('darcs show repo')) return ok('  Weak Hash: abc1\n')

      if (e.argv[0] === 'rm' || e.argv[0] === 'mv') {
        const gone = e.argv[0] === 'rm' ? e.argv.at(-1)! : e.argv[2]!

        for (const [path, held] of [...files]) {
          if (path === gone || path.startsWith(`${gone}/`)) {
            files.delete(path)

            if (e.argv[0] === 'mv') {
              files.set(e.argv[3]! + path.slice(gone.length), held)
            }
          }
        }
      }

      return ok('')
    })

    return { files, ran }
  }

  const ASK = { name: 'try/one', from: '/r', for: 'session', base: 'head' } as const
  const DROP = {
    path: COPY,
    name: 'try/one',
    vcs: 'darcs',
    isDiscard: false,
    reason: 'the session ended',
  }

  test('isolate clones once, with the ignored files, and names the main copy', async ($, on) => {
    const { files, ran } = worldOf(on, false)
    const made = await $.vcs.isolate(ASK)

    expect(made).toEqual({ path: COPY, vcs: 'darcs', revision: 'abc1' })
    expect(files.get(`${COPY}/_darcs/prefs/boring`)).toBe('mine')
    expect(await $.vcs.isolate(ASK)).toEqual(made)
    expect(ran.filter(argv => argv[1] === 'clone').length).toBe(1)
    expect(ran.filter(argv => argv[1] === 'revert').length).toBe(1)
    expect(await $.vcs.detect({ path: COPY })).toMatchObject({
      root: COPY,
      mainRoot: '/r',
    })
  })

  test('a clone that fails is denied and leaves nothing', async ($, on) => {
    const { files, ran } = worldOf(on, false, { 'darcs clone': ok('', 2) })

    expect((await $.vcs.isolate(ASK)).deny).toContain('no darcs copy')
    expect(ran.at(-1)).toEqual(['rm', '-rf', '--', COPY])
    expect([...files.keys()].some(path => path.startsWith('/h'))).toBe(false)
  })

  test('a copy another session is making is left alone', async ($, on) => {
    const { files, ran } = worldOf(on, false)
    files.set(COPY.replace('try+one', '+lock+try+one'), '')

    expect((await $.vcs.isolate(ASK)).deny).toContain('another session')
    expect(ran.some(argv => argv[1] === 'clone' || argv[0] === 'rm')).toBe(false)
  })

  test('a copy of another repository is not handed out', async ($, on) => {
    const { files } = worldOf(on, true)
    files.set(MARKER, JSON.stringify({ ...ORIGIN, main: '/other' }))

    expect((await $.vcs.isolate(ASK)).deny).toContain('a copy of /other')
  })

  test('a removal cut short says what is left', async ($, on) => {
    const { files } = worldOf(on, true, { 'rm -rf': ok('', 1) })
    const released = await $.vcs.release(DROP)

    expect(released.isReleased).toBe(true)
    expect(released.note).toContain('+removed+')
    expect(files.has(COPY)).toBe(false)
  })

  test('a copy lists its changes with its original gone', async ($, on) => {
    worldOf(on, true, {
      'darcs whatsnew': ok('M ./f.txt +1\n'),
      'darcs push': ok('', 2),
    })

    expect(
      (await $.vcs.status({ path: COPY, vcs: 'darcs' })).changes,
    ).toEqual([{ path: 'f.txt', state: 'modified' }])
  })

  test('links count as untracked, but the ignored ones', async ($, on) => {
    const { files } = worldOf(on, true, {
      find: ok('./link\n./node_modules/.bin/x\n'),
    })
    files.set(`${COPY}/_darcs/prefs/boring`, '# mine\n(^|/)node_modules($|/)\n')

    expect(
      (await $.vcs.status({ path: COPY, name: 'try/one', vcs: 'darcs' }))
        .changes,
    ).toEqual([{ path: 'link', state: 'untracked' }])
  })

  test('links are ignored by the boringfile and the global list', async ($, on) => {
    const { files } = worldOf(on, true, { find: ok('./link\n./nm/x\n./out/y\n') })
    files.set(`${COPY}/_darcs/prefs/boring`, 'link')
    files.set(`${COPY}/_darcs/prefs/prefs`, 'test make\nboringfile .boring\n')
    files.set(`${COPY}/.boring`, '^nm/\n')
    files.set('/h/.darcs/boring', '^out/\n')

    expect(
      (await $.vcs.status({ path: COPY, name: 'try/one', vcs: 'darcs' }))
        .changes,
    ).toEqual([{ path: 'link', state: 'untracked' }])
  })

  test('a copy with new folders of ignored files alone is removed', async ($, on) => {
    worldOf(on, true, { 'darcs whatsnew': ok('a ./out/\na ./out/deep/\n') })

    expect(await $.vcs.release(DROP)).toEqual({ isReleased: true })
  })

  test('a clean copy is removed', async ($, on) => {
    const { files } = worldOf(on, true)

    expect(
      await $.vcs.status({ path: COPY, name: 'try/one', vcs: 'darcs' }),
    ).toEqual({ changes: [], unpublished: 0, revision: 'abc1' })
    expect(await $.vcs.release(DROP)).toEqual({ isReleased: true })
    expect(files.has(COPY)).toBe(false)
    expect(files.has('/r/_darcs')).toBe(true)
  })

  const HELD: Record<string, Record<string, ReturnType<typeof ok>>> = {
    'a changed preference': {
      'darcs whatsnew': ok("Changing value of test from '' to './s.sh'\n"),
    },
    'a darcs that was killed': { 'darcs whatsnew': ok('', 1) },
    'a new folder added': { 'darcs whatsnew': ok('A ./dir/\n') },
    'a new link': { find: ok('./link\n') },
    'an untracked file': { 'darcs whatsnew': ok('a ./new.txt\n') },
    'a patch the original lacks': {
      'darcs push': ok(`patch ${HASH}\nAuthor: a\n  * One\n`),
    },
    'a suspended patch': {
      'darcs rebase': ok(`patch ${HASH}\nAuthor: a\n  * One\n`),
    },
    'an original that is gone': { 'darcs push': ok('', 2) },
    'a push that says something new': { 'darcs push': ok('Hello\n') },
    'a rebase that fails': { 'darcs rebase': ok('Broken', 2) },
  }

  for (const [what, answers] of Object.entries(HELD)) {
    test(`a copy is kept with ${what}, unless discarded`, async ($, on) => {
      const { files } = worldOf(on, true, answers)

      expect((await $.vcs.release(DROP)).kept).toBeTruthy()
      expect(files.has(COPY)).toBe(true)
      expect(await $.vcs.release({ ...DROP, isDiscard: true })).toEqual({
        isReleased: true,
      })
      expect(files.has(COPY)).toBe(false)
    })
  }

  test('a repository this mod did not make is never removed', async ($, on) => {
    const { files, ran } = worldOf(on, true)
    const all = { ...DROP, isDiscard: true }
    files.set('/r/_darcs/prefs/claude-copy.json', JSON.stringify(ORIGIN))

    expect((await $.vcs.release({ ...all, path: '/r' })).kept).toBeTruthy()
    expect((await $.vcs.release({ ...all, name: 'other' })).kept).toBeTruthy()
    files.delete(MARKER)
    expect((await $.vcs.release(all)).kept).toBeTruthy()
    expect(ran.some(argv => argv[0] === 'rm')).toBe(false)
  })

  test('list gives the copies this mod made', async ($, on) => {
    worldOf(on, true)
    on('vcs.list', () => [])
    on('fs.list', () => ({
      value: ['try+one', 'stray', '+removed+1+try+one'].map(name => ({
        name,
        kind: 'dir' as const,
        size: 0,
        mtimeMs: 0,
        isLink: false,
      })),
    }))

    expect(await $.vcs.list({ path: '/r' })).toEqual([
      { path: COPY, vcs: 'darcs' },
    ])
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
