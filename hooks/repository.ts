import type { EngineInterface } from 'claude-code'

export const TIMEOUT_MS = 60_000

// darcs' and diff's own messages in English, whatever the person's locale
export const ENV = { LC_ALL: 'C' }

// Declared functions, not arrows: the engine follows `$` past an import into
// those alone

export function kindOf($: EngineInterface, path: string) {
  return $.fs.stat(path).then(
    found => found.kind,
    () => null,
  )
}

/**
 * The darcs repository holding a folder: the nearest one up with `_darcs`,
 * found without starting darcs, as the pane polls this every few seconds.
 */
export async function rootOf(
  $: EngineInterface,
  path: string,
): Promise<string | null> {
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
export function realPathOf($: EngineInterface, path: string) {
  return $.fs.stat(path, { resolve: true }).then(
    found => found.realPath ?? path,
    () => path,
  )
}

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error)
