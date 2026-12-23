/**
 * Parsers for `darcs whatsnew` output (darcs 2.18 human format: paths are
 * printed as is, `./`-prefixed and relative to the repository root).
 */

export type Change = {
  path: string
  renamedFrom: string | null
  // added, modified, removed, untracked (`a`), or listed by a move line alone
  // (maybe a folder, which the caller drops)
  kind: 'A' | 'M' | 'R' | 'a' | 'move'
}

export type Counts = { added: number; removed: number; isBinary: boolean }

const SUMMARY_LINE = /^([AMRa])!? \.\/(.+?)(?: -\d+)?(?: \+\d+)?(?: r\d+)?$/
const MOVE_LINE = /^ \.\/(.+) -> \.\/(.+)$/
const HUNK_LINE = /^hunk \.\/(.+) \d+$/
const BINARY_LINE = /^binary \.\/(.+)$/

/**
 * The recorded name of a path: its own move, else the deepest moved folder
 * holding it (` ./a -> ./b` makes `b/x` recorded as `a/x`); null if unmoved.
 */
function recordedNameOf(
  path: string,
  moves: ReadonlyMap<string, string>,
): string | null {
  const own = moves.get(path)

  if (own !== undefined) {
    return own
  }

  let best: [string, string] | null = null

  for (const [to, from] of moves) {
    if (path.startsWith(`${to}/`) && (!best || to.length > best[0].length)) {
      best = [to, from]
    }
  }

  return best ? best[1] + path.slice(best[0].length) : null
}

/**
 * The changed files of `darcs whatsnew --summary`, folders left out. A move
 * lists once, under its new name, modified or not.
 */
export function changesOf(summary: string): Change[] {
  const lines = summary.split('\n')
  const moves = new Map<string, string>()
  const byPath = new Map<string, Change>()

  for (const line of lines) {
    const [, from, to] = MOVE_LINE.exec(line) ?? []

    if (from !== undefined && to !== undefined) {
      moves.set(to, from)
    }
  }

  for (const line of lines) {
    const [, kind, path] = SUMMARY_LINE.exec(line) ?? []

    if (kind !== undefined && path !== undefined && !path.endsWith('/')) {
      byPath.set(path, {
        path,
        // a new file has no recorded name, even in a moved folder
        renamedFrom: /a/i.test(kind) ? null : recordedNameOf(path, moves),
        kind: kind as Change['kind'],
      })
    }
  }

  for (const [path, from] of moves) {
    if (!byPath.has(path)) {
      byPath.set(path, { path, renamedFrom: from, kind: 'move' })
    }
  }

  return [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path))
}

/**
 * Lines added and removed per file from plain `darcs whatsnew` (no context),
 * and which files changed as binaries.
 */
export function countsOf(full: string): Map<string, Counts> {
  const counts = new Map<string, Counts>()
  const of = (path: string) => {
    const known = counts.get(path) ?? { added: 0, removed: 0, isBinary: false }

    counts.set(path, known)

    return known
  }
  let current: Counts | null = null

  for (const line of full.split('\n')) {
    const hunk = HUNK_LINE.exec(line)?.[1]
    const binary = BINARY_LINE.exec(line)?.[1]

    if (hunk !== undefined) {
      current = of(hunk)
    } else if (binary !== undefined) {
      of(binary).isBinary = true
      current = null
    } else if (current && line.startsWith('+')) {
      current.added++
    } else if (current && line.startsWith('-')) {
      current.removed++
    } else {
      current = null
    }
  }

  return counts
}

/**
 * One file's hunks from `diff -U3` output: from its first `@@`, headers off.
 */
export const hunksOf = (diffed: string): string => {
  const at = diffed.search(/^@@/m)

  return at < 0 ? '' : diffed.slice(at).replace(/\n+$/, '')
}

/**
 * Bash, run as `bash -c DIFF_SCRIPT diff RECORDED ON_DISK` from the root:
 * `diff -U3` of the recorded contents against the file on disk, either name
 * empty where the file is absent there. Fails only when diff fails.
 */
export const DIFF_SCRIPT = `diff -U3 -- <(if [ -n "$1" ]; then darcs show contents -- "$1"; fi) "\${2:-/dev/null}"
[ $? -le 1 ]`
